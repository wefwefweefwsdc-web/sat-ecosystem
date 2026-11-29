import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  ArrowUp,
  Flag,
  Camera,
  TriangleAlert,
  MapPin,
  MessageSquare,
  CirclePlay,
  Send,
  Sparkles,
  Trash2,
  X,
  type IconNode,
} from 'lucide';
import { ApiClient } from '@core/api/api-client';
import { AuthStore } from '@core/auth';
import { BugReport, QUESTION_PAGE } from '@core/support';
import {
  AiChatService,
  type ChatMessage,
  type AssistantAction,
} from '@core/ai-chat/ai-chat.service';
// By file, not the '@ui' barrel: this chunk loads on idle on every page, so keep it small.
import { Icon } from '../../ui/icon';

interface Starter {
  icon: IconNode;
  label: string;
  prompt: string;
}

/** Never in a report screenshot: the helper itself, anything typed, and marked-private areas. */
const SNAPSHOT_PRIVATE = 'app-domla-helper,input,textarea,select,[data-private],.secret,iframe,video';

let snapshotFonts: Promise<string> | null = null;
/**
 * The web-font CSS a screenshot needs, inlined once per visit. Fetching and base64-ing every
 * Inter / Source Serif subset was most of each capture's wait. A failure is not kept, and the
 * screenshot then just falls back to system fonts.
 */
function snapshotFontCss(): Promise<string> {
  snapshotFonts ??= import('html-to-image')
    .then(({ getFontEmbedCSS }) => getFontEmbedCSS(document.body))
    .catch(() => {
      snapshotFonts = null;
      return '';
    });
  return snapshotFonts;
}

const AROUND: Starter = {
  icon: MapPin,
  label: 'Show me around this page',
  prompt: 'Help me understand what I can do on this page.',
};

const STUDENT_STARTERS: Starter[] = [
  AROUND,
  {
    icon: CirclePlay,
    label: 'How do I take a practice test?',
    prompt: 'How do I take a full practice test on this platform?',
  },
  {
    icon: Sparkles,
    label: 'Where can I see my results?',
    prompt: 'Where can I see my test results and progress?',
  },
];

const STAFF_STARTERS: Starter[] = [
  AROUND,
  {
    icon: Sparkles,
    label: 'What can I do with my role?',
    prompt: 'What can I do on this platform with my role?',
  },
];

/**
 * On a question page (`QUESTION_PAGE`: exam, trial exam, homework, math-vocab quiz) Domla is
 * bug reports only: no launcher (it sat on top of answer D) and no AI chat, so it cannot be
 * used to get answers. The exam footer and the homework header open the report through
 * `BugReport`. Results and review pages keep chat.
 *
 * WRONG_CONTENT is not offered there: during a sitting it reads as "tell me if my answer is
 * right".
 */
const WRONG_CONTENT = 'Wrong content or answer';

@Component({
  selector: 'app-domla-helper',
  imports: [FormsModule, RouterLink, Icon],
  template: `
    @if (auth.isAuthenticated()) {
      <div class="domla" data-private>
        @if (open()) {
          <section
            class="panel"
            [class.panel-out]="closing()"
            role="dialog"
            [attr.aria-label]="examMode() ? 'Report a bug' : 'Domla assistant'"
            (keydown.escape)="close()"
            (keydown)="$event.stopPropagation()"
          >
            <header>
              <span class="avatar" aria-hidden="true">
                <span class="robot sm" [class.thinking]="busy()"><i></i><i></i><em></em></span>
                <span class="online"></span>
              </span>
              <div class="who">
                <b>Domla</b>
                <small [class.live]="busy()">{{ status() }}</small>
              </div>
              <button
                type="button"
                class="icon-btn close"
                aria-label="Close Domla"
                (click)="close()"
              >
                <svg [appIcon]="X"></svg>
              </button>
            </header>

            @if (!examMode()) {
            <div class="seg" role="tablist" aria-label="Domla mode">
              <span class="thumb" [class.right]="mode() === 'report'" aria-hidden="true"></span>
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="mode() === 'chat'"
                [class.active]="mode() === 'chat'"
                (click)="mode.set('chat')"
              >
                <svg [appIcon]="MessageSquare"></svg>Ask Domla
              </button>
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="mode() === 'report'"
                [class.active]="mode() === 'report'"
                (click)="startReport()"
              >
                <svg [appIcon]="Flag"></svg>Report an error
              </button>
            </div>
            }

            <div class="content" #scroller aria-live="polite">
              @if (mode() === 'chat' && !examMode()) {
                <div class="pane">
                  @if (!messages().length) {
                    <div class="hello">
                      <span class="robot lg" aria-hidden="true"><i></i><i></i><em></em></span>
                      <h3>Hi, I&#8217;m Domla</h3>
                      <p>Ask about this page, your studies, or a problem you ran into.</p>
                      <div class="chips">
                        @for (s of starters(); track s.label) {
                          <button
                            type="button"
                            class="chip"
                            (click)="ask(s.prompt)"
                          >
                            <svg [appIcon]="s.icon"></svg>
                            <span>{{ s.label }}</span>
                            <span class="arrow" aria-hidden="true">&rarr;</span>
                          </button>
                        }
                      </div>
                    </div>
                  }
                  <div class="thread">
                    @for (m of messages(); track $index) {
                      <div class="row" [class.mine]="m.role === 'user'">
                        @if (m.role !== 'user') {
                          <span class="mini" aria-hidden="true"></span>
                        }
                        <div class="bubble">{{ m.content }}</div>
                      </div>
                    }
                    @if (busy()) {
                      <div class="row">
                        <span class="mini" aria-hidden="true"></span>
                        <div class="bubble typing" role="status" aria-label="Domla is typing">
                          <i></i><i></i><i></i>
                        </div>
                      </div>
                    }
                  </div>
                  @if (actions().length) {
                    <div class="actions">
                      @for (a of actions(); track a.url) {
                        @if (isExternal(a.url)) {
                          <a class="chip" [href]="a.url" target="_blank" rel="noopener noreferrer">
                            <span>{{ a.label }}</span>
                            <span class="arrow" aria-hidden="true">&nearr;</span>
                          </a>
                        } @else {
                          <a class="chip" [routerLink]="a.url" (click)="close()">
                            <span>{{ a.label }}</span>
                            <span class="arrow" aria-hidden="true">&rarr;</span>
                          </a>
                        }
                      }
                    </div>
                  }
                </div>
              } @else {
                <div class="pane">
                  @if (examMode()) {
                    <p class="callout warn only-bugs" role="note">
                      <svg [appIcon]="TriangleAlert"></svg>
                      <span
                        ><b>Only for bugs.</b> While you are in a test or homework, nobody
                        answers questions or helps with answers here. What you write goes to
                        our team, not to an AI.
                        <span class="uz" lang="uz"
                          ><b>Faqat xatolar uchun.</b> Test yoki uy vazifasi paytida savollarga
                          javob berilmaydi va yordam ko&#8216;rsatilmaydi. &#171;Tushunmadim&#187;
                          deb yozmang &#8212; faqat sahifadagi nosozlik haqida yozing.</span
                        ></span
                      >
                    </p>
                    <h3>Report a bug</h3>
                    <p>
                      Something not loading, a broken picture, a missing option? Tell us what
                      you saw. Your timer keeps running while this is open.
                    </p>
                  } @else {
                    <h3>Let&#8217;s get this fixed</h3>
                    <p>
                      Tell us what happened on <code>{{ page() || '/' }}</code> and what you
                      expected instead.
                    </p>
                  }
                  @if (lastIssue()) {
                    <p class="callout warn">
                      <svg [appIcon]="TriangleAlert"></svg>
                      <span>Detected: {{ lastIssue() }}. It will be added to your report.</span>
                    </p>
                  }
                  <label class="field">
                    <span>Error type</span>
                    <select [(ngModel)]="category">
                      <option>Something is broken</option>
                      @if (!examMode()) {
                        <option>Wrong content or answer</option>
                      }
                      <option>Payment or access</option>
                      <option>Design or usability</option>
                    </select>
                  </label>
                  @if (capturing()) {
                    <div class="shot-skeleton" role="status">
                      <svg [appIcon]="Camera"></svg>Taking a page snapshot&#8230;
                    </div>
                  } @else if (screenshot()) {
                    <figure class="shot">
                      <img [src]="screenshot()" alt="Screenshot to attach to your report" />
                      <button
                        type="button"
                        class="icon-btn remove"
                        aria-label="Remove screenshot"
                        (click)="screenshot.set('')"
                      >
                        <svg [appIcon]="Trash2"></svg>
                      </button>
                      <figcaption><svg [appIcon]="Camera"></svg>Page snapshot attached</figcaption>
                    </figure>
                  }
                  <p class="hint">
                    The visible page snapshot goes to support. Check it for private information
                    before sending. Form fields and marked private areas are left out.
                  </p>
                </div>
              }
              @if (notice()) {
                <p class="callout" role="status">{{ notice() }}</p>
              }
              @if (error()) {
                <p class="callout bad" role="alert">
                  <svg [appIcon]="TriangleAlert"></svg><span>{{ error() }}</span>
                </p>
              }
            </div>

            <form
              class="composer"
              [class.tall]="mode() === 'report'"
              (submit)="$event.preventDefault(); submit()"
            >
              <textarea
                #box
                name="message"
                [(ngModel)]="draft"
                [placeholder]="placeholder()"
                maxlength="4000"
                aria-label="Message"
                [rows]="mode() === 'report' ? 3 : 1"
                (keydown.enter)="onEnter($event)"
              ></textarea>
              <button
                type="submit"
                class="send"
                [class.wide]="mode() === 'report'"
                [class.sending]="busy()"
                [disabled]="busy() || capturing() || !draft.trim()"
                [attr.aria-label]="mode() === 'report' ? 'Send report' : 'Send message'"
              >
                @if (mode() === 'report') {
                  <svg [appIcon]="Send"></svg><span>{{ busy() ? 'Sending' : 'Send' }}</span>
                } @else {
                  <svg [appIcon]="ArrowUp"></svg>
                }
              </button>
            </form>
          </section>
        }
        @if (!examMode()) {
        <button
          class="launcher"
          type="button"
          [class.is-open]="open()"
          [attr.aria-expanded]="open()"
          [attr.aria-label]="open() ? 'Close Domla assistant' : 'Open Domla assistant'"
          (click)="toggle()"
        >
          <span class="halo" aria-hidden="true"></span>
          <span class="robot" [class.thinking]="busy()" aria-hidden="true"
            ><i></i><i></i><em></em
          ></span>
          <span class="label"
            ><span>Domla<small>Ask / report</small></span></span
          >
        </button>
        }
      </div>
    }
  `,
  styles: [
    `
      :host {
        position: relative;
        z-index: 1000;
      }
      .domla {
        /* Navy from the brand ramp (--brand-950 … --brand-400), lifted for a dark glass panel. */
        --ink: #eef5ff;
        --muted: #9fb5cf;
        --faint: #6f88a8;
        --raise: #15335a;
        --line: rgba(148, 186, 235, 0.14);
        --accent: #4a90d9;
        --glow: #7cc4ff;
        --good: #5fd3a5;
        --bad: #ff9f9f;
        --spring: cubic-bezier(0.2, 0.9, 0.25, 1.18);
        --ease: cubic-bezier(0.22, 1, 0.36, 1);
        position: fixed;
        right: 18px;
        /* --domla-lift: a page's own bottom bar (the question bank's "N topics selected")
           sets it on <html> so the launcher steps up instead of covering that bar. */
        bottom: calc(82px + var(--domla-lift, 0px) + env(safe-area-inset-bottom));
        transition: bottom 0.35s var(--ease);
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 12px;
        max-width: calc(100vw - 24px);
        font-family: inherit;
        font-size: 14px;
        color: var(--ink);
        pointer-events: none;
      }
      .domla > * {
        pointer-events: auto;
      }
      button,
      a,
      textarea,
      select {
        font: inherit;
      }
      button,
      a {
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
      }
      button:focus-visible,
      a:focus-visible,
      select:focus-visible {
        outline: 2px solid var(--glow);
        outline-offset: 2px;
      }
      svg {
        flex: none;
      }

      /* ── Launcher ─────────────────────────────────────────── */
      .launcher {
        position: relative;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 7px 18px 7px 7px;
        border-radius: 999px;
        border: 1px solid rgba(124, 196, 255, 0.28);
        background: linear-gradient(135deg, #0b4a8f 0%, #00294f 60%, #001f3f 100%);
        color: #fff;
        box-shadow:
          0 12px 30px -10px rgba(0, 31, 63, 0.6),
          inset 0 1px 0 rgba(255, 255, 255, 0.14);
        transition:
          transform 0.4s var(--spring),
          box-shadow 0.35s var(--ease),
          gap 0.4s var(--ease),
          padding 0.4s var(--ease);
        animation: launcher-in 0.7s var(--spring) 0.2s backwards;
      }
      .launcher:hover {
        transform: translateY(-3px);
        box-shadow:
          0 18px 38px -12px rgba(0, 31, 63, 0.7),
          0 0 0 5px rgba(74, 144, 217, 0.16),
          inset 0 1px 0 rgba(255, 255, 255, 0.14);
      }
      .launcher:active {
        transform: translateY(-1px) scale(0.96);
      }
      .launcher.is-open {
        gap: 0;
        padding-right: 7px;
      }
      .launcher:hover .robot {
        rotate: -10deg;
      }
      .halo {
        position: absolute;
        inset: -1px;
        border-radius: inherit;
        pointer-events: none;
        animation: halo 5s var(--ease) 1.5s infinite;
      }
      .is-open .halo {
        animation: none;
      }
      .label {
        display: grid;
        grid-template-columns: 1fr;
        transition:
          grid-template-columns 0.45s var(--ease),
          opacity 0.25s ease;
      }
      .label > span {
        min-width: 0;
        overflow: hidden;
        white-space: nowrap;
        text-align: left;
        font-weight: 650;
        font-size: 14px;
        line-height: 1.15;
        letter-spacing: 0.01em;
      }
      .label small {
        display: block;
        margin-top: 2px;
        font-size: 11px;
        font-weight: 500;
        letter-spacing: 0.02em;
        color: #a8c3e5;
      }
      .is-open .label {
        grid-template-columns: 0fr;
        opacity: 0;
      }

      /* ── The robot ────────────────────────────────────────── */
      .robot {
        position: relative;
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        background: radial-gradient(circle at 32% 26%, #effcff 0%, #a6e0ff 38%, #5b97f0 100%);
        box-shadow:
          inset 0 -4px 7px rgba(0, 41, 79, 0.35),
          0 3px 10px rgba(0, 15, 35, 0.35);
        transition: rotate 0.45s var(--spring);
        animation: bob 4.5s ease-in-out infinite;
      }
      .robot::before {
        content: '';
        position: absolute;
        top: -5px;
        left: 50%;
        width: 2px;
        height: 7px;
        margin-left: -1px;
        border-radius: 2px;
        background: #a6e0ff;
      }
      .robot::after {
        content: '';
        position: absolute;
        top: -9px;
        left: 50%;
        width: 6px;
        height: 6px;
        margin-left: -3px;
        border-radius: 50%;
        background: var(--glow);
        box-shadow: 0 0 8px 2px rgba(124, 196, 255, 0.75);
        animation: beacon 2.6s ease-in-out infinite;
      }
      .robot i {
        width: 5px;
        height: 8px;
        margin-top: -4px;
        border-radius: 3px;
        background: #0a2342;
        animation: blink 5.5s infinite;
      }
      .robot em {
        position: absolute;
        bottom: 9px;
        left: 50%;
        width: 10px;
        height: 5px;
        margin-left: -5px;
        border-bottom: 2px solid #0a2342;
        border-radius: 0 0 8px 8px;
      }
      .robot.thinking i {
        animation: scan 1.1s ease-in-out infinite;
      }
      .robot.thinking::after {
        animation-duration: 0.8s;
      }
      .robot.sm {
        width: 36px;
        height: 36px;
      }
      .robot.lg {
        width: 54px;
        height: 54px;
        gap: 9px;
        margin: 10px 0 4px;
      }
      .robot.lg i {
        width: 6px;
        height: 10px;
      }
      .robot.lg em {
        bottom: 13px;
        width: 13px;
        margin-left: -6.5px;
      }

      /* ── Panel ────────────────────────────────────────────── */
      .panel {
        width: 384px;
        max-width: calc(100vw - 24px);
        max-height: min(640px, calc(100dvh - 180px));
        display: flex;
        flex-direction: column;
        overflow: hidden;
        border-radius: 24px;
        border: 1px solid var(--line);
        background: linear-gradient(180deg, rgba(15, 39, 70, 0.97), rgba(7, 24, 45, 0.98));
        backdrop-filter: blur(18px) saturate(140%);
        -webkit-backdrop-filter: blur(18px) saturate(140%);
        box-shadow:
          0 32px 80px -24px rgba(0, 12, 30, 0.75),
          inset 0 1px 0 rgba(255, 255, 255, 0.06);
        transform-origin: bottom right;
      }
      .panel {
        animation: panel-in 0.45s var(--spring) backwards;
      }
      .panel-out {
        animation: panel-out 0.2s ease-in forwards;
        pointer-events: none;
      }
      header {
        position: relative;
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 16px 14px 14px 16px;
        overflow: hidden;
      }
      header::before {
        content: '';
        position: absolute;
        inset: -60% -30% -20%;
        pointer-events: none;
        background:
          radial-gradient(36% 55% at 22% 40%, rgba(74, 144, 217, 0.32), transparent 70%),
          radial-gradient(30% 45% at 78% 20%, rgba(124, 196, 255, 0.2), transparent 70%);
        animation: aurora 14s ease-in-out infinite alternate;
      }
      header > * {
        position: relative;
      }
      .avatar {
        display: block;
        margin-top: 6px;
      }
      .online {
        position: absolute;
        right: -1px;
        bottom: 0;
        width: 11px;
        height: 11px;
        border-radius: 50%;
        background: var(--good);
        border: 2px solid #10294a;
      }
      .online::after {
        content: '';
        position: absolute;
        inset: -2px;
        border-radius: 50%;
        background: var(--good);
        animation: ping 2.6s var(--ease) infinite;
      }
      .who b {
        display: block;
        font-size: 15.5px;
        font-weight: 700;
        letter-spacing: 0.01em;
      }
      .who small {
        display: block;
        margin-top: 1px;
        font-size: 12px;
        color: var(--muted);
        transition: color 0.25s;
      }
      .who small.live {
        color: var(--glow);
      }
      .icon-btn {
        display: grid;
        place-items: center;
        width: 34px;
        height: 34px;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: rgba(255, 255, 255, 0.07);
        color: var(--muted);
        transition:
          background 0.2s,
          color 0.2s,
          transform 0.35s var(--spring);
      }
      .icon-btn svg {
        width: 16px;
        height: 16px;
      }
      .icon-btn:hover {
        background: rgba(255, 255, 255, 0.13);
        color: #fff;
      }
      .close {
        margin-left: auto;
        align-self: flex-start;
      }
      .close:hover {
        transform: rotate(90deg);
      }

      /* ── Mode switch ──────────────────────────────────────── */
      .seg {
        position: relative;
        display: grid;
        grid-template-columns: 1fr 1fr;
        margin: 0 14px 2px;
        padding: 4px;
        border-radius: 14px;
        border: 1px solid var(--line);
        background: rgba(0, 15, 35, 0.45);
      }
      .thumb {
        position: absolute;
        top: 4px;
        bottom: 4px;
        left: 4px;
        width: calc(50% - 4px);
        border-radius: 10px;
        background: linear-gradient(135deg, #1d5fae, #134a8a);
        box-shadow:
          0 6px 16px -6px rgba(21, 101, 192, 0.75),
          inset 0 1px 0 rgba(255, 255, 255, 0.16);
        transition: transform 0.5s var(--spring);
      }
      .thumb.right {
        transform: translateX(100%);
      }
      .seg button {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        padding: 9px 6px;
        border: 0;
        border-radius: 10px;
        background: transparent;
        color: var(--muted);
        font-size: 13px;
        font-weight: 600;
        transition: color 0.3s;
      }
      .seg button:hover {
        color: #d7ebff;
      }
      .seg button.active {
        color: #fff;
      }
      .seg svg {
        width: 15px;
        height: 15px;
      }

      /* ── Content ──────────────────────────────────────────── */
      .content {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        padding: 14px 16px 6px;
        scrollbar-width: thin;
        scrollbar-color: rgba(148, 186, 235, 0.25) transparent;
      }
      .pane {
        animation: pane-in 0.35s var(--ease) backwards;
      }
      h3 {
        margin: 0 0 6px;
        font-size: 19px;
        font-weight: 700;
        letter-spacing: -0.01em;
        text-wrap: balance;
      }
      p {
        margin: 0 0 10px;
        font-size: 13px;
        line-height: 1.6;
        color: var(--muted);
      }
      code {
        padding: 2px 6px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.08);
        font-family: 'JetBrains Mono', ui-monospace, monospace;
        font-size: 11.5px;
        color: #d7ebff;
        overflow-wrap: anywhere;
      }
      .hello {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
      }
      .chips,
      .actions {
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 100%;
      }
      .actions {
        margin-top: 10px;
        padding-left: 30px;
        width: auto;
      }
      .chip {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        padding: 11px 14px;
        border-radius: 14px;
        border: 1px solid rgba(74, 144, 217, 0.24);
        background: rgba(74, 144, 217, 0.1);
        color: #d7ebff;
        font-size: 13px;
        font-weight: 550;
        text-align: left;
        text-decoration: none;
        transition:
          background 0.25s,
          border-color 0.25s,
          transform 0.35s var(--spring);
      }
      .chip:hover {
        background: rgba(74, 144, 217, 0.2);
        border-color: rgba(124, 196, 255, 0.5);
        transform: translateX(3px);
      }
      .chip:active {
        transform: scale(0.98);
      }
      .chip svg {
        width: 16px;
        height: 16px;
        color: var(--glow);
      }
      .chip .arrow {
        margin-left: auto;
        color: var(--glow);
        transition: transform 0.35s var(--spring);
      }
      .chip:hover .arrow {
        transform: translateX(3px);
      }
      .chip {
        animation: chip-in 0.45s var(--spring) backwards;
      }
      .chips .chip {
        animation-delay: 0.12s;
      }
      .chip:nth-child(2) {
        animation-delay: 0.07s;
      }
      .chips .chip:nth-child(2) {
        animation-delay: 0.19s;
      }
      .chip:nth-child(3) {
        animation-delay: 0.14s;
      }
      .chips .chip:nth-child(3) {
        animation-delay: 0.26s;
      }

      /* ── Thread ───────────────────────────────────────────── */
      .thread {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .hello + .thread:empty {
        display: none;
      }
      .row {
        display: flex;
        align-items: flex-end;
        gap: 8px;
        transform-origin: bottom left;
      }
      .row.mine {
        justify-content: flex-end;
        transform-origin: bottom right;
      }
      .row {
        animation: msg-in 0.42s var(--spring) backwards;
      }
      .mini {
        flex: none;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        background: radial-gradient(circle at 32% 26%, #effcff 0%, #a6e0ff 38%, #5b97f0 100%);
        box-shadow: inset 0 -2px 4px rgba(0, 41, 79, 0.35);
      }
      .bubble {
        max-width: 85%;
        padding: 10px 13px;
        border-radius: 18px 18px 18px 6px;
        border: 1px solid var(--line);
        background: var(--raise);
        font-size: 13.5px;
        line-height: 1.55;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .mine .bubble {
        border-color: transparent;
        border-radius: 18px 18px 6px 18px;
        background: linear-gradient(135deg, #1565c0, #0b4a8f);
        color: #fff;
        box-shadow: 0 10px 22px -12px rgba(21, 101, 192, 0.9);
      }
      .typing {
        display: inline-flex;
        gap: 4px;
        padding: 13px 14px;
      }
      .typing i {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--glow);
        opacity: 0.4;
        animation: dot 1.2s ease-in-out infinite;
      }
      .typing i:nth-child(2) {
        animation-delay: 0.15s;
      }
      .typing i:nth-child(3) {
        animation-delay: 0.3s;
      }

      /* ── Report ───────────────────────────────────────────── */
      .field {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin: 4px 0 12px;
        font-size: 11.5px;
        font-weight: 600;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: var(--faint);
      }
      select {
        appearance: none;
        width: 100%;
        padding: 10px 36px 10px 12px;
        border-radius: 12px;
        border: 1px solid var(--line);
        background: rgba(0, 15, 35, 0.45)
          url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%239fb5cf' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")
          no-repeat right 12px center / 14px;
        color: var(--ink);
        font-size: 13.5px;
        font-weight: 500;
        letter-spacing: 0;
        text-transform: none;
        transition:
          border-color 0.2s,
          box-shadow 0.2s;
      }
      select:focus {
        outline: none;
        border-color: var(--accent);
        box-shadow: 0 0 0 3px rgba(74, 144, 217, 0.25);
      }
      option {
        background: #0f2746;
        color: #fff;
      }
      .shot-skeleton {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        height: 120px;
        border-radius: 14px;
        border: 1px dashed rgba(148, 186, 235, 0.25);
        background: linear-gradient(
            100deg,
            rgba(255, 255, 255, 0.03) 30%,
            rgba(255, 255, 255, 0.1) 50%,
            rgba(255, 255, 255, 0.03) 70%
          )
          0 0 / 250% 100%;
        color: var(--muted);
        font-size: 12.5px;
        animation: shimmer 1.4s linear infinite;
      }
      .shot-skeleton svg {
        width: 16px;
        height: 16px;
        animation: pulse 1.2s ease-in-out infinite;
      }
      .shot {
        position: relative;
        margin: 0;
        overflow: hidden;
        border-radius: 14px;
        border: 1px solid var(--line);
        background: #06152a;
      }
      .shot img {
        display: block;
        width: 100%;
        max-height: 180px;
        object-fit: cover;
        object-position: top;
      }
      .shot figcaption {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 8px 12px;
        font-size: 12px;
        color: var(--muted);
      }
      .shot figcaption svg {
        width: 14px;
        height: 14px;
        color: var(--good);
      }
      .remove {
        position: absolute;
        top: 8px;
        right: 8px;
        background: rgba(0, 15, 35, 0.72);
        backdrop-filter: blur(6px);
      }
      .remove:hover {
        color: var(--bad);
        transform: scale(1.08);
      }
      .hint {
        margin: 10px 0 4px;
        font-size: 11px;
        line-height: 1.55;
        color: var(--faint);
      }
      .callout {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        margin: 10px 0 4px;
        padding: 10px 12px;
        border-radius: 12px;
        border: 1px solid rgba(124, 196, 255, 0.2);
        background: rgba(124, 196, 255, 0.08);
        font-size: 12.5px;
        line-height: 1.5;
        color: #cfe6ff;
      }
      .callout svg {
        width: 15px;
        height: 15px;
        margin-top: 2px;
      }
      .callout.warn {
        border-color: rgba(255, 196, 107, 0.25);
        background: rgba(255, 196, 107, 0.08);
        color: #ffe2b3;
      }
      .callout .uz {
        display: block;
        margin-top: 6px;
        padding-top: 6px;
        border-top: 1px solid rgba(255, 196, 107, 0.2);
      }
      .callout.bad {
        border-color: rgba(255, 130, 130, 0.28);
        background: rgba(255, 130, 130, 0.08);
        color: var(--bad);
      }
      .callout,
      .shot {
        animation: pop-in 0.4s var(--spring) backwards;
      }

      /* ── Composer ─────────────────────────────────────────── */
      .composer {
        display: flex;
        align-items: flex-end;
        gap: 8px;
        margin: 8px 12px 12px;
        padding: 5px 5px 5px 14px;
        border-radius: 20px;
        border: 1px solid var(--line);
        background: rgba(0, 15, 35, 0.5);
        transition:
          border-color 0.25s,
          box-shadow 0.25s;
      }
      .composer:focus-within {
        border-color: rgba(74, 144, 217, 0.6);
        box-shadow: 0 0 0 4px rgba(74, 144, 217, 0.15);
      }
      textarea {
        flex: 1;
        min-width: 0;
        min-height: 1.45em;
        max-height: 120px;
        padding: 8px 0;
        border: 0;
        outline: none;
        resize: none;
        background: transparent;
        color: var(--ink);
        font-size: 13.5px;
        line-height: 1.45;
        field-sizing: content;
      }
      .composer.tall textarea {
        min-height: 4.35em;
      }
      textarea::placeholder {
        color: var(--faint);
      }
      .send {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        width: 36px;
        height: 36px;
        padding: 0;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(135deg, #4a90d9, #1565c0);
        color: #fff;
        font-size: 13px;
        font-weight: 650;
        box-shadow: 0 8px 18px -8px rgba(21, 101, 192, 0.95);
        transition:
          transform 0.35s var(--spring),
          opacity 0.2s,
          filter 0.2s,
          width 0.35s var(--ease);
      }
      .send.wide {
        width: auto;
        padding: 0 14px;
      }
      .send svg {
        width: 17px;
        height: 17px;
      }
      .send.wide svg {
        width: 15px;
        height: 15px;
      }
      .send:hover:not(:disabled) {
        transform: translateY(-1px) scale(1.06);
        filter: brightness(1.1);
      }
      .send:active:not(:disabled) {
        transform: scale(0.92);
      }
      .send:disabled {
        opacity: 0.35;
        cursor: not-allowed;
        box-shadow: none;
      }
      .send.sending {
        opacity: 0.85;
        cursor: wait;
      }
      .send.sending svg {
        animation: lift 0.9s ease-in-out infinite;
      }

      /* ── Motion ───────────────────────────────────────────── */
      @keyframes launcher-in {
        from {
          opacity: 0;
          transform: translateY(24px) scale(0.85);
        }
      }
      @keyframes halo {
        0% {
          box-shadow: 0 0 0 0 rgba(124, 196, 255, 0.45);
        }
        35%,
        100% {
          box-shadow: 0 0 0 14px rgba(124, 196, 255, 0);
        }
      }
      @keyframes bob {
        50% {
          transform: translateY(-3px);
        }
      }
      @keyframes beacon {
        50% {
          opacity: 0.45;
          box-shadow: 0 0 3px 1px rgba(124, 196, 255, 0.4);
        }
      }
      @keyframes blink {
        0%,
        46%,
        50%,
        100% {
          transform: scaleY(1);
        }
        48% {
          transform: scaleY(0.12);
        }
      }
      @keyframes scan {
        0%,
        100% {
          transform: translateX(-2px);
        }
        50% {
          transform: translateX(2px);
        }
      }
      @keyframes panel-in {
        from {
          opacity: 0;
          transform: translateY(20px) scale(0.9);
        }
      }
      @keyframes panel-out {
        to {
          opacity: 0;
          transform: translateY(14px) scale(0.94);
        }
      }
      @keyframes aurora {
        to {
          transform: translate3d(10%, 8%, 0) rotate(8deg);
        }
      }
      @keyframes ping {
        0% {
          transform: scale(1);
          opacity: 0.6;
        }
        80%,
        100% {
          transform: scale(2.4);
          opacity: 0;
        }
      }
      @keyframes pane-in {
        from {
          opacity: 0;
          transform: translateY(8px);
        }
      }
      @keyframes chip-in {
        from {
          opacity: 0;
          transform: translateY(10px) scale(0.97);
        }
      }
      @keyframes msg-in {
        from {
          opacity: 0;
          transform: translateY(10px) scale(0.95);
        }
      }
      @keyframes dot {
        0%,
        60%,
        100% {
          transform: translateY(0);
          opacity: 0.4;
        }
        30% {
          transform: translateY(-5px);
          opacity: 1;
        }
      }
      @keyframes pop-in {
        from {
          opacity: 0;
          transform: scale(0.95);
        }
      }
      @keyframes shimmer {
        to {
          background-position: -150% 0;
        }
      }
      @keyframes pulse {
        50% {
          opacity: 0.4;
          transform: scale(0.9);
        }
      }
      @keyframes lift {
        50% {
          transform: translateY(-3px);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        *,
        *::before,
        *::after {
          animation-duration: 0.01ms !important;
          animation-iteration-count: 1 !important;
          animation-delay: 0s !important;
          transition-duration: 0.01ms !important;
        }
      }
      @media (max-width: 480px) {
        .domla {
          right: 12px;
          left: 12px;
          max-width: none;
        }
        .panel {
          width: 100%;
          max-width: none;
          max-height: calc(100dvh - 170px);
        }
        .launcher {
          padding: 6px 15px 6px 6px;
        }
        .robot:not(.sm):not(.lg) {
          width: 36px;
          height: 36px;
        }
      }
    `,
  ],
})
export class DomlaHelper {
  protected readonly auth = inject(AuthStore);
  private readonly api = inject(ApiClient);
  private readonly ai = inject(AiChatService);
  private readonly router = inject(Router);
  private readonly destroy = inject(DestroyRef);
  private readonly bugReport = inject(BugReport);

  protected readonly ArrowUp = ArrowUp;
  protected readonly Flag = Flag;
  protected readonly Camera = Camera;
  protected readonly TriangleAlert = TriangleAlert;
  protected readonly MessageSquare = MessageSquare;
  protected readonly Send = Send;
  protected readonly Trash2 = Trash2;
  protected readonly X = X;

  readonly lastIssue = signal('');
  readonly open = signal(false);
  readonly mode = signal<'chat' | 'report'>('chat');
  readonly messages = signal<ChatMessage[]>([]);
  readonly actions = signal<AssistantAction[]>([]);
  readonly busy = signal(false);
  readonly screenshot = signal('');
  readonly capturing = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly page = signal('');
  /**
   * The address bar's path, kept apart from `page` (which only a report or an open panel reads).
   * On a question page Domla is bug reports only — see QUESTION_PAGE. The API refuses the chat
   * too while a test or homework is open, which covers a second tab or device.
   */
  private readonly path = signal(this.router.url.split(/[?#]/)[0]);
  protected readonly examMode = computed(() => QUESTION_PAGE.test(this.path()));
  readonly closing = signal(false);
  private closeTimer: ReturnType<typeof setTimeout> | undefined;
  draft = '';
  category = 'Something is broken';

  protected readonly starters = computed(() =>
    this.auth.user()?.role === 'student' ? STUDENT_STARTERS : STAFF_STARTERS,
  );
  protected readonly status = computed(() => {
    if (this.busy()) return this.mode() === 'report' ? 'Sending your report…' : 'Typing…';
    if (this.examMode()) return 'Bug reports only';
    return this.mode() === 'report' ? 'Here to pass it on' : 'Your platform companion';
  });
  protected readonly placeholder = computed(() => {
    if (this.examMode()) return 'Describe the bug, not a question / Xatoni yozing, savolni emas';
    return this.mode() === 'report' ? 'What went wrong?' : 'Ask Domla anything…';
  });

  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');

  constructor() {
    const record = (error: unknown) => {
      const name = error instanceof Error ? error.name : 'Unhandled browser error';
      this.lastIssue.set(/^[A-Za-z ]{1,80}$/.test(name) ? name : 'Browser error');
    };
    const onError = (e: ErrorEvent) => record(e.error);
    const onRejection = (e: PromiseRejectionEvent) => record(e.reason);
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    this.destroy.onDestroy(() => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      clearTimeout(this.closeTimer);
    });
    this.router.events.pipe(takeUntilDestroyed(this.destroy)).subscribe((e) => {
      if (e instanceof NavigationEnd) {
        const path = e.urlAfterRedirects.split(/[?#]/)[0];
        const wasExam = this.examMode();
        this.page.set(path);
        this.path.set(path);
        if (QUESTION_PAGE.test(path)) {
          clearTimeout(this.closeTimer);
          this.closing.set(false);
          this.open.set(false);
          this.mode.set('report');
          if (this.category === WRONG_CONTENT) this.category = 'Something is broken';
        } else if (wasExam) {
          // Out of the test or homework: Domla is a chat again.
          this.mode.set('chat');
        }
        this.lastIssue.set('');
        this.screenshot.set('');
        if (this.mode() === 'report')
          this.notice.set('Page changed. Open Report an error again to capture this page.');
      }
    });
    if (this.examMode()) this.mode.set('report');
    // "Report a bug" in the exam footer or the homework header. A request made before this
    // chunk loaded still counts: `seen` starts at 0.
    let seen = 0;
    effect(() => {
      const requests = this.bugReport.requests();
      if (requests === seen) return;
      seen = requests;
      untracked(() => {
        if (!this.auth.isAuthenticated()) return;
        clearTimeout(this.closeTimer);
        this.closing.set(false);
        this.open.set(true);
        void this.startReport();
      });
    });
    effect(() => {
      if (!this.auth.user()) {
        this.open.set(false);
        this.messages.set([]);
        this.screenshot.set('');
        this.draft = '';
      }
    });
    // Keep the newest message in view, and land on it when the panel opens.
    effect(() => {
      this.messages();
      this.actions();
      this.busy();
      const el = this.scroller()?.nativeElement;
      if (el) requestAnimationFrame(() => el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }));
    });
    // Straight to typing on desktop; on a phone that would throw the keyboard over the page.
    effect(() => {
      const box = this.box()?.nativeElement;
      if (box && matchMedia('(pointer: fine)').matches) box.focus({ preventScroll: true });
    });
  }
  toggle() {
    if (this.open() && !this.closing()) {
      this.close();
      return;
    }
    // Opening, or clicked again mid-close: stay open.
    clearTimeout(this.closeTimer);
    this.closing.set(false);
    this.open.set(true);
    this.page.set(this.router.url.split(/[?#]/)[0]);
    // Inline the web fonts while the person is still reading the panel, so "Report a problem"
    // only has to draw the page.
    const idle = (globalThis as { requestIdleCallback?: (fn: () => void) => void }).requestIdleCallback;
    if (idle) idle(() => void snapshotFontCss());
    else setTimeout(() => void snapshotFontCss(), 1500);
  }
  /**
   * Plays the panel's exit before it leaves the DOM. Done by hand, not with `animate.leave`:
   * that runtime would add 10 kB to every page's initial bundle for this one animation.
   */
  /** The one outside link Domla may give: the Telegram chat where printed books are ordered. */
  protected isExternal(url: string): boolean {
    return url === 'https://t.me/satislomxon';
  }

  close() {
    if (!this.open() || this.closing()) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.open.set(false);
      return;
    }
    this.closing.set(true);
    this.closeTimer = setTimeout(() => {
      this.closing.set(false);
      this.open.set(false);
    }, 190);
  }
  /** Enter sends a chat message; Shift+Enter, and Enter in a report, start a new line. */
  onEnter(event: Event) {
    const key = event as KeyboardEvent;
    if (this.mode() !== 'chat' || key.shiftKey || key.isComposing) return;
    key.preventDefault();
    this.submit();
  }
  async startReport() {
    if (this.capturing()) return;
    this.mode.set('report');
    this.page.set(this.router.url.split(/[?#]/)[0]);
    this.notice.set('');
    this.error.set('');
    this.screenshot.set('');
    this.capturing.set(true);
    try {
      // Let the "capturing" state paint before the main thread is busy cloning the page.
      await new Promise<void>((done) => {
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
        setTimeout(done, 120);
      });
      const [{ toPng }, fontEmbedCSS] = await Promise.all([
        import('html-to-image'),
        Promise.race([snapshotFontCss(), new Promise<string>((done) => setTimeout(() => done(''), 4000))]),
      ]);
      const fold = innerHeight;
      const image = await toPng(document.body, {
        cacheBust: false,
        pixelRatio: 0.75,
        width: innerWidth,
        height: fold,
        fontEmbedCSS,
        style: { transform: `translateY(-${scrollY}px)` },
        filter: (node) => {
          if (!(node instanceof Element)) return true;
          if (node.matches(SNAPSHOT_PRIVATE)) return false;
          // Only what is above the bottom of the screen can be in the picture. On a long list,
          // leaving the rest out of the clone is most of the speed. Anything above the screen
          // stays: removing it would reflow the page and shift what is on screen.
          return node.getBoundingClientRect().top <= fold;
        },
      });
      if (image.length <= 1500000) this.screenshot.set(image);
      else this.notice.set('Snapshot is too large. You can still send your description.');
    } catch {
      this.notice.set('Snapshot unavailable on this page. You can still send your description.');
    } finally {
      this.capturing.set(false);
    }
  }
  ask(message: string) {
    this.draft = message;
    this.submit();
  }
  submit() {
    const text = this.draft.trim();
    if (!text || this.busy()) return;
    this.error.set('');
    this.notice.set('');
    this.busy.set(true);
    // On a question page nothing typed here ever reaches the AI.
    if (this.mode() === 'report' || this.examMode()) {
      this.api
        .post('/reports', {
          subject:
            this.examMode() && this.category === WRONG_CONTENT ? 'Something is broken' : this.category,
          message: text + (this.lastIssue() ? '\nBrowser issue: ' + this.lastIssue() : ''),
          page_path: this.page(),
          ...(this.screenshot() ? { screenshot: this.screenshot() } : {}),
        })
        .pipe(takeUntilDestroyed(this.destroy))
        .subscribe({
          next: () => {
            this.busy.set(false);
            this.draft = '';
            this.screenshot.set('');
            this.notice.set('Report saved. Our team will review it. Thank you!');
          },
          error: () => {
            this.busy.set(false);
            this.error.set(
              'Report was not saved. Your description is still here; please try again.',
            );
          },
        });
      return;
    }
    const history = this.messages().slice(-10);
    this.messages.update((m) => [...m, { role: 'user', content: text }]);
    this.actions.set([]);
    this.draft = '';
    this.ai
      .sendAssistantMessage(
        text,
        history,
        this.router.url.split(/[?#]/)[0],
        this.lastIssue() || undefined,
      )
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe({
        next: (r) => {
          this.busy.set(false);
          this.messages.update((m) => [...m, { role: 'assistant', content: r.reply }]);
          // A path inside the app, or the Telegram link printed books are ordered through.
          this.actions.set(
            r.actions.filter((a) => /^\/(?!\/)/.test(a.url) || this.isExternal(a.url)),
          );
        },
        error: () => {
          this.busy.set(false);
          this.draft = text;
          this.error.set('Domla is unavailable. Try again or use Report an error.');
        },
      });
  }
}

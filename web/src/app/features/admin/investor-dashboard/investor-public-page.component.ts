import { Component, DestroyRef, afterNextRender, inject, signal } from '@angular/core';
import { Meta } from '@angular/platform-browser';
import { BookOpen, Lock, LockKeyhole } from 'lucide';
import { Icon } from '@ui';
import { InvestorDashboardComponent } from './investor-dashboard.component';

/** Per tab, so a reload works once the address bar no longer holds the token. */
const TOKEN_KEY = 'investor_token';
/** Where the API's share URL puts the token: `/investor#t=<token>`. */
const TOKEN_IN_FRAGMENT = /[#&]t=([A-Za-z0-9_-]{16,64})/;
/** The same shape, for a value read back from storage, which anything on this origin could write. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

// Storage can be switched off or full, and then it throws. Without it the token still works for
// this load; only a reload, with the fragment gone, falls through to the invalid-link message.

function storedToken(): string | null {
  try {
    const token = sessionStorage.getItem(TOKEN_KEY);
    return token && TOKEN_SHAPE.test(token) ? token : null;
  } catch {
    return null;
  }
}

function rememberToken(token: string): void {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Nothing to do: see above.
  }
}

function forgetToken(): void {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage that cannot be read holds nothing to forget.
  }
}

/** A link just opened wins over one remembered from earlier in this tab. */
function initialToken(): string | null {
  const match = TOKEN_IN_FRAGMENT.exec(location.hash);
  if (!match) return storedToken();
  const token = match[1];
  rememberToken(token);
  return token;
}

/**
 * `/investor`: the investor dashboard for someone holding a share link and no account.
 *
 * The token is the whole credential, so it travels in the fragment, which a browser never sends
 * to a server or puts in a Referer. On arrival it moves to session storage and the fragment is
 * wiped, which takes it out of the address bar, the history entry and any bookmark or screenshot
 * made from here on. The API checks the token on every request and answers an unknown, expired or
 * revoked one alike, so this page has one message for all three - and without a token it never
 * builds the dashboard, which would otherwise ask the API with whatever session this browser has.
 */
@Component({
  selector: 'app-investor-public-page',
  imports: [Icon, InvestorDashboardComponent],
  host: { class: 'block min-h-screen bg-[#F6F8FB] text-[#334155]' },
  template: `
    <header class="border-b border-[#E3E8F0] bg-white">
      <div
        class="mx-auto flex max-w-7xl flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-3 text-sm sm:px-6"
      >
        <span class="flex items-center gap-2">
          <span class="shrink-0 rounded-md bg-primary p-1.5 text-primary-foreground">
            <svg [appIcon]="BookOpen" class="h-4 w-4"></svg>
          </span>
          <span class="font-serif font-bold tracking-tight text-primary">SAT Ecosystem</span>
        </span>
        <span class="text-[#64748B]" aria-hidden="true">·</span>
        <span class="font-medium text-[#0B1F33]">Investor overview</span>
        <span class="text-[#64748B]" aria-hidden="true">·</span>
        <span
          class="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-[#64748B]"
        >
          <svg [appIcon]="Lock" class="h-3.5 w-3.5"></svg>
          Confidential
        </span>
      </div>
    </header>

    <main class="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      @if (token(); as t) {
        <app-investor-dashboard mode="public" [token]="t" (denied)="onDenied()" />
      } @else {
        <div
          role="alert"
          class="mx-auto mt-6 max-w-md rounded-xl border border-[#E3E8F0] bg-white p-8 text-center sm:mt-16"
        >
          <div
            class="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary"
          >
            <svg [appIcon]="LockKeyhole" class="h-6 w-6"></svg>
          </div>
          <h1 class="text-lg font-semibold text-[#0B1F33]">This link is invalid or has expired.</h1>
          <p class="mt-2 text-sm text-[#64748B]">
            Ask the person who shared it with you for a new one.
          </p>
        </div>
      }
    </main>
  `,
})
export class InvestorPublicPageComponent {
  protected readonly BookOpen = BookOpen;
  protected readonly Lock = Lock;
  protected readonly LockKeyhole = LockKeyhole;

  protected readonly token = signal<string | null>(initialToken());

  constructor() {
    // A malformed leftover is as good as none; leave nothing behind.
    if (!this.token()) forgetToken();

    // The page is reachable by anyone holding a link, so keep it out of search results. Only
    // this tag is removed on the way out; the rest of the app sets no robots tag of its own.
    const meta = inject(Meta);
    const robots = meta.addTag({ name: 'robots', content: 'noindex, nofollow' });
    inject(DestroyRef).onDestroy(() => {
      if (robots) meta.removeTagElement(robots);
    });

    // By the first render the router has already written this navigation's URL, fragment and
    // all, and nothing writes it again, so the fragment stays gone. `history.state` is passed
    // through because it holds the router's navigation ids, which it reads back on Back/Forward.
    afterNextRender(() => {
      if (!location.hash) return;
      history.replaceState(history.state, '', location.pathname + location.search);
    });
  }

  protected onDenied(): void {
    forgetToken();
    this.token.set(null);
  }
}

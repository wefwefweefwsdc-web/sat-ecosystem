import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ChevronDown, Copy, Download, KeyRound, RefreshCw, Sparkles, UserPlus, Users } from 'lucide';
import { Button, Card, Icon, Input, Label, ToastService } from '@ui';
import { ApiClient } from '@core/api/api-client';
import { apiErrorMessage } from '@core/api/api-error';

/**
 * `/admin/account-generator` — a stack of ready-made logins for pupils who cannot sign up.
 *
 * The centre generates `1@satecosystem.com` … `50@satecosystem.com`, one shared password, and
 * hands the slips out. Numbering continues across every generation ever run on that domain, so
 * pressing the button again never re-issues an address somebody is already holding — the server
 * owns that rule; this page only shows what came back.
 */

/** What became of a batch's addresses since they were issued — counted by the server. */
interface BatchHealth {
  found: number;
  missing: number;
  inactive: number;
  never_logged_in: number;
  password_changed: number;
}

interface GeneratedBatch {
  id: number;
  label: string | null;
  domain: string;
  password: string;
  first_number: number;
  last_number: number;
  emails: string[];
  count: number;
  created_by_name: string | null;
  created_at: string;
  health: BatchHealth;
}

interface GenerateBody {
  count: number;
  domain: string;
  password: string;
  label: string | null;
}

/**
 * The host part login's email check accepts (Zod's `z.email()`), so the generator cannot issue an
 * address its own pupils are refused at the sign-in form with. The server holds the same rule.
 */
const DOMAIN = /^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/;
const DOMAIN_MAX = 240;
const PASSWORD_MAX = 72;

/** The server's alphabet: no I, l, 1, O or 0, because the password goes up on a board. */
const PASSWORD_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
/** About 57 bits — far past online guessing, and still short enough to copy off a board. */
const PASSWORD_LENGTH = 10;

/**
 * A fresh shared password. Drawn without modulo bias (a byte at or above the largest multiple of
 * the alphabet's length is thrown away, not folded) and kept only once it has the upper, lower
 * and digit the server requires.
 */
function randomPassword(): string {
  const n = PASSWORD_ALPHABET.length;
  const limit = 256 - (256 % n);
  for (;;) {
    let out = '';
    while (out.length < PASSWORD_LENGTH) {
      for (const byte of crypto.getRandomValues(new Uint8Array(PASSWORD_LENGTH * 2))) {
        if (byte >= limit) continue;
        out += PASSWORD_ALPHABET.charAt(byte % n);
        if (out.length === PASSWORD_LENGTH) break;
      }
    }
    if (/[A-Z]/.test(out) && /[a-z]/.test(out) && /[0-9]/.test(out)) return out;
  }
}

/** Tab-separated, so a paste into Sheets or Excel lands as two columns instead of one. */
function sheetRows(batch: GeneratedBatch): string {
  return ['Email\tPassword', ...batch.emails.map((e) => `${e}\t${batch.password}`)].join('\n');
}

/** RFC 4180: a field holding a comma, a quote or a line break is quoted, its quotes doubled. */
function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function csvRows(batch: GeneratedBatch): string {
  const password = csvField(batch.password);
  return ['email,password', ...batch.emails.map((e) => `${csvField(e)},${password}`)].join('\n');
}

function fileName(batch: GeneratedBatch): string {
  const slug = (batch.label ?? batch.domain).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `accounts-${slug || 'batch'}-${batch.first_number}-${batch.last_number}.csv`;
}

function download(text: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

interface HealthChip {
  key: string;
  text: string;
  hint: string;
  tone: string;
}

const TONE = {
  good: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  bad: 'bg-destructive/10 text-destructive',
  warn: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  quiet: 'bg-muted text-muted-foreground',
};

/**
 * One batch, as a card the admin can copy out of. The same component renders the generation that
 * just happened and every one before it — a list you cannot get back out is not a record.
 */
@Component({
  selector: 'app-account-batch-card',
  imports: [Button, Card, Icon],
  host: { class: 'block' },
  template: `
    <div
      appCard
      [class]="
        fresh()
          ? 'overflow-hidden border-primary/40 ring-1 ring-primary/20'
          : 'overflow-hidden'
      "
    >
      <div class="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 bg-muted/30 px-5 py-4">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <h3 class="truncate text-base font-semibold">{{ title() }}</h3>
            @if (fresh()) {
              <span class="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">New</span>
            }
          </div>
          <p class="mt-0.5 text-sm text-muted-foreground">{{ subtitle() }}</p>
          @if (chips().length) {
            <div class="mt-2 flex flex-wrap gap-1.5">
              @for (chip of chips(); track chip.key) {
                <span
                  [class]="'rounded-full px-2 py-0.5 text-xs font-medium tabular-nums ' + chip.tone"
                  [attr.title]="chip.hint"
                >{{ chip.text }}</span>
              }
            </div>
          }
        </div>

        <div class="flex shrink-0 flex-wrap items-center gap-2">
          <button appButton variant="outline" size="sm" class="gap-1.5" (click)="copy(emailLines(), 'Emails')">
            <svg [appIcon]="Copy" class="h-3.5 w-3.5"></svg>
            Emails
          </button>
          <button appButton variant="outline" size="sm" class="gap-1.5" (click)="copy(sheet(), 'Email and password')">
            <svg [appIcon]="Copy" class="h-3.5 w-3.5"></svg>
            For Excel
          </button>
          <button appButton variant="outline" size="sm" class="gap-1.5" (click)="saveCsv()">
            <svg [appIcon]="Download" class="h-3.5 w-3.5"></svg>
            CSV
          </button>
        </div>
      </div>

      <div class="space-y-4 px-5 py-4">
        <div class="flex flex-wrap items-center gap-3 rounded-xl border border-border/60 bg-muted/40 px-4 py-3">
          <svg [appIcon]="KeyRound" class="h-4 w-4 shrink-0 text-muted-foreground"></svg>
          <span class="text-sm text-muted-foreground">Password for all {{ batch().count }} accounts</span>
          <code class="rounded-md bg-background px-2.5 py-1 font-mono text-sm font-semibold">{{ batch().password }}</code>
          <button
            appButton
            variant="ghost"
            size="sm"
            class="ml-auto gap-1.5"
            (click)="copy(batch().password, 'Password')"
          >
            <svg [appIcon]="Copy" class="h-3.5 w-3.5"></svg>
            Copy
          </button>
        </div>

        @if (expanded()) {
          <div class="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            @for (email of batch().emails; track email) {
              <button
                type="button"
                class="group flex items-center gap-2 rounded-lg border border-border/60 bg-card px-3 py-2 text-left font-mono text-sm transition-colors hover:border-primary/50 hover:bg-muted"
                (click)="copy(email, email)"
              >
                <span class="truncate">{{ email }}</span>
                <svg
                  [appIcon]="Copy"
                  class="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
                ></svg>
              </button>
            }
          </div>
        }

        <button
          appButton
          variant="ghost"
          size="sm"
          class="w-full gap-1.5 text-muted-foreground"
          (click)="expanded.set(!expanded())"
        >
          <svg
            [appIcon]="ChevronDown"
            class="h-4 w-4 transition-transform"
            [class.rotate-180]="expanded()"
          ></svg>
          {{ expanded() ? 'Hide the list' : showLabel() }}
        </button>
      </div>
    </div>
  `,
})
export class AccountBatchCard {
  readonly batch = input.required<GeneratedBatch>();
  /** The generation that just ran is highlighted and open; history starts collapsed. */
  readonly fresh = input(false);

  private readonly toast = inject(ToastService);

  protected readonly ChevronDown = ChevronDown;
  protected readonly Copy = Copy;
  protected readonly Download = Download;
  protected readonly KeyRound = KeyRound;

  protected readonly expanded = signal(false);

  protected readonly title = computed(() => this.batch().label || `${this.batch().count} accounts`);

  protected readonly subtitle = computed(() => {
    const b = this.batch();
    const range = b.first_number === b.last_number ? `#${b.first_number}` : `#${b.first_number}–#${b.last_number}`;
    const when = new Date(b.created_at).toLocaleString();
    const who = b.created_by_name ? ` · ${b.created_by_name}` : '';
    return `${b.domain} · ${range} · ${when}${who}`;
  });

  /**
   * Whether the logins on the slips still work. Every address was created when the batch was, so
   * a missing one was deleted afterwards, and a changed password means the board password no
   * longer opens that account.
   */
  protected readonly chips = computed<HealthChip[]>(() => {
    const { count, health: h } = this.batch();
    if (count === 0) return [];
    const out: HealthChip[] = [];
    if (h.missing === 0) {
      out.push({
        key: 'found',
        text: count === 1 ? 'Account exists' : `All ${count} exist`,
        hint: 'Every address in this batch still has an account.',
        tone: TONE.good,
      });
    } else {
      out.push({
        key: 'missing',
        text: `${h.missing} missing`,
        hint: 'Deleted since this batch was made. These logins no longer work.',
        tone: TONE.bad,
      });
    }
    if (h.inactive) {
      out.push({
        key: 'inactive',
        text: `${h.inactive} deactivated`,
        hint: 'Deactivated accounts cannot sign in.',
        tone: TONE.warn,
      });
    }
    if (h.password_changed) {
      out.push({
        key: 'password',
        text: `${h.password_changed} changed password`,
        hint: 'The pupil or an admin changed the password, so the shared password no longer opens these.',
        tone: TONE.warn,
      });
    }
    if (h.never_logged_in) {
      out.push({
        key: 'never',
        text: h.never_logged_in === h.found ? 'Never signed in' : `${h.never_logged_in} never signed in`,
        hint: 'Accounts nobody has signed in to yet.',
        tone: TONE.quiet,
      });
    }
    return out;
  });

  protected readonly showLabel = computed(() => `Show all ${this.batch().count}`);
  protected readonly emailLines = computed(() => this.batch().emails.join('\n'));
  protected readonly sheet = computed(() => sheetRows(this.batch()));

  ngOnInit(): void {
    this.expanded.set(this.fresh());
  }

  /** "Copied" only once the browser has actually taken the text. */
  protected async copy(text: string, what: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.toast.toast({ title: 'Copied', description: what });
    } catch {
      this.toast.toast({
        variant: 'destructive',
        title: 'Could not copy',
        description: 'The browser blocked the clipboard. Download the CSV instead.',
      });
    }
  }

  protected saveCsv(): void {
    download(csvRows(this.batch()), fileName(this.batch()));
    this.toast.toast({ title: 'Downloaded', description: fileName(this.batch()) });
  }
}

@Component({
  selector: 'app-admin-account-generator-page',
  imports: [Button, Card, Icon, Input, Label, AccountBatchCard],
  host: { class: 'block space-y-6' },
  template: `
    <div>
      <h1 class="flex items-center gap-2 text-2xl font-bold">
        <svg [appIcon]="UserPlus" class="h-6 w-6 text-primary"></svg>
        Account Generator
      </h1>
      <p class="mt-1 text-muted-foreground">{{ blurb }}</p>
    </div>

    <div appCard class="p-5">
      <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div class="space-y-2">
          <label appLabel for="gen-count">How many</label>
          <input
            appInput
            id="gen-count"
            type="number"
            min="1"
            max="500"
            step="1"
            [value]="count()"
            (input)="count.set($any($event.target).valueAsNumber)"
          />
        </div>

        <div class="space-y-2">
          <label appLabel for="gen-domain">Domain</label>
          <input
            appInput
            id="gen-domain"
            maxlength="240"
            autocomplete="off"
            spellcheck="false"
            [value]="domain()"
            (input)="domain.set($any($event.target).value)"
          />
        </div>

        <div class="space-y-2">
          <label appLabel for="gen-password">Shared password</label>
          <div class="flex gap-2">
            <input
              appInput
              id="gen-password"
              class="font-mono"
              maxlength="72"
              autocomplete="off"
              spellcheck="false"
              [value]="password()"
              (input)="password.set($any($event.target).value)"
            />
            <button
              appButton
              type="button"
              variant="outline"
              size="icon"
              class="shrink-0"
              title="New password"
              aria-label="New password"
              (click)="newPassword()"
            >
              <svg [appIcon]="RefreshCw" class="h-4 w-4"></svg>
            </button>
          </div>
        </div>

        <div class="space-y-2">
          <label appLabel for="gen-label">Label (optional)</label>
          <input
            appInput
            id="gen-label"
            maxlength="200"
            placeholder="14-maktab, 2-guruh"
            [value]="label()"
            (input)="label.set($any($event.target).value)"
          />
        </div>
      </div>

      <div class="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p class="text-sm text-muted-foreground">{{ preview() }}</p>
        <button appButton class="gap-2" [disabled]="busy() || !valid()" (click)="generate()">
          <svg [appIcon]="Sparkles" class="h-4 w-4"></svg>
          {{ busy() ? 'Creating...' : buttonLabel() }}
        </button>
      </div>

      @for (hint of hints(); track hint) {
        <p class="mt-2 text-sm text-amber-600 dark:text-amber-500">{{ hint }}</p>
      }
    </div>

    @if (created(); as batch) {
      <app-account-batch-card [batch]="batch" [fresh]="true" />
    }

    <div class="space-y-3">
      <h2 class="flex items-center gap-2 text-lg font-semibold">
        <svg [appIcon]="Users" class="h-5 w-5 text-muted-foreground"></svg>
        Previous generations
      </h2>

      @if (loading()) {
        <div class="space-y-2">
          @for (i of skeletons; track i) {
            <div class="h-24 animate-pulse rounded-xl bg-muted"></div>
          }
        </div>
      } @else if (loadError(); as message) {
        <div class="rounded-2xl border border-destructive/30 bg-destructive/5 px-5 py-8 text-center">
          <p class="text-sm text-destructive">{{ message }}</p>
          <button appButton variant="outline" size="sm" class="mt-3" (click)="load()">Try again</button>
        </div>
      } @else if (history().length === 0) {
        <div class="rounded-2xl border-2 border-dashed border-muted-foreground/20 py-12 text-center">
          <p class="text-muted-foreground">Nothing generated yet.</p>
        </div>
      } @else {
        @for (batch of history(); track batch.id) {
          <app-account-batch-card [batch]="batch" />
        }
      }
    </div>
  `,
})
export class AdminAccountGeneratorPage {
  private readonly api = inject(ApiClient);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly RefreshCw = RefreshCw;
  protected readonly Sparkles = Sparkles;
  protected readonly UserPlus = UserPlus;
  protected readonly Users = Users;

  protected readonly blurb =
    'Ready-made logins for pupils who will not sign up themselves. Numbering carries on from every previous generation, so the same address is never handed out twice.';
  protected readonly skeletons = [0, 1, 2];

  protected readonly count = signal(20);
  protected readonly domain = signal('satecosystem.com');
  /**
   * A fresh password every time the page opens. A fixed default would be the same password on
   * every centre's slips, so anyone who knew it could sign in as any generated pupil.
   */
  protected readonly password = signal(randomPassword());
  protected readonly label = signal('');

  protected readonly busy = signal(false);
  protected readonly loading = signal(true);
  protected readonly loadError = signal<string | null>(null);
  protected readonly created = signal<GeneratedBatch | null>(null);
  private readonly batches = signal<GeneratedBatch[]>([]);

  private readonly normalizedDomain = computed(() => this.domain().trim().toLowerCase());

  /** The fresh card is shown above on its own, so it is dropped from the history beneath it. */
  protected readonly history = computed(() => {
    const freshId = this.created()?.id;
    return this.batches().filter((b) => b.id !== freshId);
  });

  private readonly countHint = computed(() => {
    const n = this.count();
    return Number.isInteger(n) && n >= 1 && n <= 500 ? null : 'Enter a whole number from 1 to 500.';
  });

  private readonly domainHint = computed(() => {
    const d = this.normalizedDomain();
    if (!d) return 'Enter a domain.';
    if (d.length > DOMAIN_MAX) return 'The domain is too long.';
    if (!DOMAIN.test(d)) {
      return 'The domain must look like school.uz: letters, digits and hyphens, ending in a dot and two or more letters.';
    }
    return null;
  });

  /** The server's password rule, plus two the slips need: no spaces, and nothing a spreadsheet reads as a formula. */
  private readonly passwordHint = computed(() => {
    const p = this.password();
    if (p.length < 8) return 'Password must be at least 8 characters.';
    if (p.length > PASSWORD_MAX) return 'Password must be at most 72 characters.';
    if (/\s/.test(p)) return 'Password must not contain spaces.';
    if (!/[A-Z]/.test(p)) return 'Password must contain an uppercase letter.';
    if (!/[a-z]/.test(p)) return 'Password must contain a lowercase letter.';
    if (!/[0-9]/.test(p)) return 'Password must contain a digit.';
    if (/^[=+\-@]/.test(p)) return 'Password must not start with = + - or @, or Excel reads it as a formula.';
    return null;
  });

  protected readonly hints = computed(() =>
    [this.countHint(), this.domainHint(), this.passwordHint()].filter((h): h is string => h !== null),
  );

  protected readonly valid = computed(() => this.hints().length === 0);

  protected readonly buttonLabel = computed(() => {
    if (this.countHint()) return 'Create accounts';
    const n = this.count();
    return n === 1 ? 'Create 1 account' : `Create ${n} accounts`;
  });

  /**
   * A fact rather than a prediction: the server decides the starting number, and it also looks at
   * accounts made by hand, which this page cannot see.
   */
  protected readonly preview = computed(() => {
    if (this.domainHint()) return '';
    const domain = this.normalizedDomain();
    const last = this.batches()
      .filter((b) => b.domain === domain)
      .reduce((max, b) => Math.max(max, b.last_number), 0);
    if (!last) return `Nothing has been generated on ${domain} yet.`;
    return `Last batch on ${domain} ended at #${last}. The next one carries on from there.`;
  });

  ngOnInit(): void {
    this.load();
  }

  protected newPassword(): void {
    this.password.set(randomPassword());
  }

  /** `quiet` re-reads the list behind what is on screen, without the skeleton or an error panel. */
  protected load(quiet = false): void {
    if (!quiet) {
      this.loading.set(true);
      this.loadError.set(null);
    }
    this.api
      .get<GeneratedBatch[]>('/users/generated-accounts')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rows) => {
          this.batches.set(rows);
          this.loading.set(false);
          this.loadError.set(null);
        },
        error: (err: unknown) => {
          this.loading.set(false);
          if (!quiet) this.loadError.set(apiErrorMessage(err, 'Could not load the previous generations.'));
        },
      });
  }

  protected generate(): void {
    if (this.busy() || !this.valid()) return;
    const body: GenerateBody = {
      count: this.count(),
      domain: this.normalizedDomain(),
      password: this.password(),
      label: this.label().trim() || null,
    };

    this.busy.set(true);
    this.api
      .post<GeneratedBatch>('/users/generate-accounts', body)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (batch) => {
          this.busy.set(false);
          this.created.set(batch);
          this.batches.update((rows) => [batch, ...rows]);
          this.label.set('');
          this.toast.toast({
            title: `${batch.count} accounts created`,
            description: `${batch.emails[0]} … ${batch.emails[batch.emails.length - 1]}`,
          });
        },
        error: (err: unknown) => {
          this.busy.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not generate the accounts',
            description: apiErrorMessage(err, 'Xatolik yuz berdi'),
          });
          // A timeout or a dropped connection says nothing about whether the server committed the
          // batch. Re-reading the list means one that did go through is shown, not lost.
          this.load(true);
        },
      });
  }
}

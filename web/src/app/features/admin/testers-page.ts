import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  Check,
  Copy,
  Eye,
  FlaskConical,
  Gift,
  Info,
  Search,
  TimerOff,
  UserPlus,
  Users,
  X,
} from 'lucide';
import { ALERT_DIALOG, Badge, Button, CARD, Icon, Input, ToastService } from '@ui';
import {
  AdminService,
  type AdminUser,
  type EndTrialResult,
  type UserRole,
} from '@core/admin';
import { ApiClient } from '@core/api/api-client';
import { apiErrorMessage } from '@core/api/api-error';

/**
 * `/admin/testers` — who is inside preview mode, and what they can see that nobody else can.
 *
 * Preview mode was manageable before this page existed: the flag is one field on the user row
 * and the Users table's row menu flips it. That is a fine way to change it and a bad way to
 * *run* it. The people who need adding are a handful out of 1,800-odd rows, the only way to see
 * who is already in was to spot an amber badge while paging through the table, and there was
 * nowhere at all that said what being in the preview actually hands somebody.
 *
 * So this screen is a view over data that already exists rather than anything new underneath:
 * `GET /users?is_preview=true` is the roster, `PATCH /users/:id` adds and removes, and
 * `GET /preview/status` supplies the part the users table cannot know — the features, and the
 * two environment settings that let an account see one without carrying the flag.
 *
 * Why `last_login_at` is the column next to each tester rather than "tester since": a
 * `preview_since` timestamp would need a new column, and columns ship on their own deploy in
 * this repo, one ahead of the code that reads them. Last login also answers the better
 * question. A tester who has not signed in since being added is not testing anything.
 *
 * The free-week column and the button beside it are here for one reason: the half-price code a
 * pupil gets *after* their free week runs out falls due seven days later, and nothing in the
 * platform brings that forward. There is no scheduler anywhere in this codebase — a lapsed
 * subscription is simply a past date that nobody has looked at yet. So without this the only
 * ways to see what a tester gets next were to wait a week or to edit the `users` table by hand.
 */

interface PreviewFeature {
  name: string;
  label: string;
  description: string;
  open_to_everyone: boolean;
}

interface PreviewStatus {
  tester_count: number;
  bootstrap_emails: string[];
  features: PreviewFeature[];
}

/** Enough to hold every tester this will ever realistically have, in one request. */
const ROSTER_SIZE = 100;

/** Below this a search matches most of the database, so it is not run at all. */
const MIN_SEARCH = 2;

/**
 * How long the free week lasts. Duplicated from the API deliberately and used for nothing but
 * the words in a cell: the server owns the real arithmetic, and what this drives is whether the
 * column reads "ends Tue" or "ended Tue". If the two ever disagree the column is a day out, and
 * the button still does exactly what the server says it does.
 */
const TRIAL_DAYS = 7;

const DAY_MS = 86_400_000;

const ROLE_COLORS: Record<UserRole, string> = {
  admin: 'bg-purple-100 text-purple-700 border-purple-200',
  teacher: 'bg-blue-100 text-blue-700 border-blue-200',
  student: 'bg-green-100 text-green-700 border-green-200',
  head_counselor: 'bg-orange-100 text-orange-700 border-orange-200',
  cashier: 'bg-teal-100 text-teal-700 border-teal-200',
  offline_teacher: 'bg-amber-100 text-amber-800 border-amber-200',
  manager: 'bg-sky-100 text-sky-700 border-sky-200',
  checker: 'bg-violet-100 text-violet-700',
  head_manager: 'bg-indigo-100 text-indigo-700 border-indigo-200',
};

const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin',
  teacher: 'Teacher',
  student: 'Student',
  head_counselor: 'Head Counselor',
  cashier: 'Cashier',
  offline_teacher: 'Offline Teacher',
  manager: 'Manager',
  head_manager: 'Head Manager',
  checker: 'Checker',
};

function date(value: string): string {
  return new Date(value).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function dateTime(value: string | null): string {
  if (!value) return 'Never';
  return new Date(value).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

@Component({
  selector: 'app-admin-testers-page',
  imports: [Badge, Button, Icon, Input, ...ALERT_DIALOG, ...CARD],
  host: { class: 'block space-y-6' },
  template: `
    <div class="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 class="flex items-center gap-2 text-2xl font-bold">
          <svg [appIcon]="FlaskConical" class="h-6 w-6 text-primary"></svg>
          Testers
        </h1>
        <p class="mt-1 text-muted-foreground">
          Accounts that can see features which are deployed but not released yet
        </p>
      </div>
      <div class="rounded-xl border bg-muted/30 px-4 py-2 text-center">
        <p class="text-2xl font-bold leading-none">{{ testers().length }}</p>
        <p class="mt-1 text-xs text-muted-foreground">in the preview</p>
      </div>
    </div>

    <!-- Add a tester -->
    <div appCard>
      <div appCardHeader>
        <h3 appCardTitle class="flex items-center gap-2">
          <svg [appIcon]="UserPlus" class="h-4 w-4"></svg>
          Add a tester
        </h3>
        <p class="text-sm text-muted-foreground">
          Search by name or email, then press Add. It takes effect on their next click — they do
          not need to sign out and back in.
        </p>
      </div>
      <div appCardContent class="space-y-3">
        <div class="relative">
          <svg
            [appIcon]="Search"
            class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          ></svg>
          <input
            appInput
            class="pl-9"
            placeholder="Name or email…"
            [value]="query()"
            (input)="onSearch($any($event.target).value)"
          />
        </div>

        @if (query().length >= MIN_SEARCH) {
          @if (searching()) {
            <p class="py-4 text-center text-sm text-muted-foreground">Searching…</p>
          } @else if (results().length === 0) {
            <p class="py-4 text-center text-sm text-muted-foreground">
              Nobody matches “{{ query() }}”.
            </p>
          } @else {
            <ul class="divide-y divide-border overflow-hidden rounded-lg border">
              @for (u of results(); track u.id) {
                <li class="flex items-center justify-between gap-3 px-3 py-2">
                  <div class="min-w-0">
                    <p class="truncate text-sm font-medium">{{ u.full_name || u.email }}</p>
                    <p class="truncate text-xs text-muted-foreground">{{ u.email }}</p>
                  </div>
                  @if (u.is_preview) {
                    <span class="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                      <svg [appIcon]="Check" class="h-3.5 w-3.5"></svg>
                      Already a tester
                    </span>
                  } @else {
                    <button
                      appButton
                      size="sm"
                      variant="outline"
                      class="shrink-0 gap-1.5"
                      [disabled]="busyId() !== null"
                      (click)="add(u)"
                    >
                      <svg [appIcon]="UserPlus" class="h-3.5 w-3.5"></svg>
                      {{ busyId() === u.id ? 'Adding…' : 'Add' }}
                    </button>
                  }
                </li>
              }
            </ul>
          }
        }
      </div>
    </div>

    <!-- The roster -->
    <div appCard>
      <div appCardHeader>
        <h3 appCardTitle class="flex items-center gap-2">
          <svg [appIcon]="Users" class="h-4 w-4"></svg>
          Current testers
        </h3>
      </div>
      <div appCardContent>
        @if (loading()) {
          <div class="space-y-2">
            @for (i of skeletons; track i) {
              <div class="h-14 animate-pulse rounded-lg bg-muted"></div>
            }
          </div>
        } @else if (testers().length === 0) {
          <div class="rounded-xl border-2 border-dashed border-muted-foreground/20 py-12 text-center">
            <svg
              [appIcon]="FlaskConical"
              class="mx-auto mb-3 h-10 w-10 text-muted-foreground/40"
            ></svg>
            <p class="font-semibold text-muted-foreground">Nobody is in the preview yet</p>
            <p class="mt-1 text-sm text-muted-foreground">
              Use the search above to add the first one.
            </p>
          </div>
        } @else {
          <div class="overflow-x-auto rounded-xl border">
            <table class="w-full text-sm">
              <thead class="bg-muted/50">
                <tr>
                  <th class="px-4 py-3 text-left font-semibold">Tester</th>
                  <th class="px-4 py-3 text-left font-semibold">Role</th>
                  <th class="px-4 py-3 text-left font-semibold">Free week</th>
                  <th class="px-4 py-3 text-left font-semibold">Last seen</th>
                  <th class="px-4 py-3"></th>
                </tr>
              </thead>
              <tbody class="divide-y divide-border">
                @for (u of testers(); track u.id) {
                  <tr class="transition-colors hover:bg-muted/30">
                    <td class="px-4 py-3">
                      <p class="font-medium">{{ u.full_name || '—' }}</p>
                      <p class="text-xs text-muted-foreground">{{ u.email }}</p>
                    </td>
                    <td class="px-4 py-3">
                      <span appBadge variant="outline" [class]="roleClass(u.role)">
                        {{ roleLabel(u.role) }}
                      </span>
                    </td>
                    <td class="px-4 py-3">
                      @switch (weekState(u)) {
                        @case ('never') {
                          <span class="text-muted-foreground">Not taken</span>
                        }
                        @case ('running') {
                          <span
                            class="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400"
                          >
                            Ends {{ weekEnds(u) }}
                          </span>
                        }
                        @default {
                          <span class="text-muted-foreground">Ended {{ weekEnds(u) }}</span>
                        }
                      }
                    </td>
                    <td class="px-4 py-3 text-muted-foreground">
                      {{ lastSeen(u) }}
                    </td>
                    <td class="px-4 py-3">
                      <div class="flex items-center justify-end gap-1">
                        @if (weekState(u) !== 'never') {
                          <button
                            appButton
                            size="sm"
                            variant="ghost"
                            class="gap-1.5 text-muted-foreground hover:text-foreground"
                            [disabled]="busyId() !== null"
                            (click)="askEndTrial(u)"
                          >
                            <svg
                              [appIcon]="weekState(u) === 'running' ? TimerOff : Gift"
                              class="h-3.5 w-3.5"
                            ></svg>
                            {{ trialActionLabel(u) }}
                          </button>
                        }
                        <button
                          appButton
                          size="sm"
                          variant="ghost"
                          class="gap-1.5 text-muted-foreground hover:text-destructive"
                          [disabled]="busyId() !== null"
                          (click)="remove(u)"
                        >
                          <svg [appIcon]="X" class="h-3.5 w-3.5"></svg>
                          {{ busyId() === u.id ? 'Removing…' : 'Remove' }}
                        </button>
                      </div>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          @if (truncated()) {
            <p class="mt-3 text-xs text-muted-foreground">
              Showing the first {{ ROSTER_SIZE }} of {{ total() }}.
            </p>
          }
        }
      </div>
    </div>

    <!-- What being a tester actually hands somebody -->
    <div appCard>
      <div appCardHeader>
        <h3 appCardTitle class="flex items-center gap-2">
          <svg [appIcon]="Eye" class="h-4 w-4"></svg>
          What testers can see
        </h3>
        <p class="text-sm text-muted-foreground">
          Everyone else gets a 404 on these, not a “not allowed” — the point is that the feature
          looks like it does not exist.
        </p>
      </div>
      <div appCardContent class="space-y-3">
        @for (f of features(); track f.name) {
          <div class="rounded-lg border p-3">
            <div class="flex flex-wrap items-center gap-2">
              <p class="font-semibold">{{ f.label }}</p>
              <code class="rounded bg-muted px-1.5 py-0.5 text-xs">{{ f.name }}</code>
              @if (f.open_to_everyone) {
                <span
                  class="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400"
                >
                  Released to everyone
                </span>
              }
            </div>
            <p class="mt-1.5 text-sm text-muted-foreground">{{ f.description }}</p>
            @if (f.open_to_everyone) {
              <p class="mt-2 text-xs text-muted-foreground">
                PREVIEW_OPEN names this feature, so every pupil already has it and adding a
                tester changes nothing here.
              </p>
            }
          </div>
        }
        @if (features().length === 0 && !statusLoading()) {
          <p class="py-4 text-center text-sm text-muted-foreground">
            Nothing is behind preview mode right now.
          </p>
        }

        @if (bootstrapEmails().length > 0) {
          <div class="flex gap-2 rounded-lg border border-dashed p-3">
            <svg [appIcon]="Info" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"></svg>
            <div class="text-sm text-muted-foreground">
              <p>
                These addresses see every preview feature whether or not they are on the list
                above, because PREVIEW_EMAILS names them. They are set in the deployment
                environment, so they cannot be removed from here:
              </p>
              <p class="mt-1 font-mono text-xs text-foreground">
                {{ bootstrapEmails().join(', ') }}
              </p>
            </div>
          </div>
        }
      </div>
    </div>

    <!-- What the last End free week actually did. Kept on screen rather than toasted away,
         because the code is the thing the admin came here to read. -->
    @if (result(); as r) {
      <div appCard class="border-primary/30">
        <div appCardHeader>
          <h3 appCardTitle class="flex items-center gap-2">
            <svg [appIcon]="Gift" class="h-4 w-4 text-primary"></svg>
            {{ r.full_name || r.email }}
          </h3>
          <p class="text-sm text-muted-foreground">
            @if (r.subscription_ended) {
              Their free week is over as of now.
            } @else {
              Their free week is marked as over. Their subscription was left alone — it was paid
              for or granted by an admin, and a purchase is never cut short to end a free week.
            }
          </p>
        </div>
        <div appCardContent class="space-y-3">
          @if (r.offer; as offer) {
            <div class="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-3">
              <code class="rounded bg-background px-2 py-1 font-mono text-base font-bold">
                {{ offer.code }}
              </code>
              <span class="text-sm text-muted-foreground">
                {{ offer.discount_percent }}% off, until {{ offerExpiry(offer.expires_at) }}
              </span>
              @if (offer.used_at) {
                <span
                  class="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400"
                >
                  Already used
                </span>
              }
              <button
                appButton
                size="sm"
                variant="outline"
                class="ml-auto gap-1.5"
                (click)="copyCode(offer.code)"
              >
                <svg [appIcon]="Copy" class="h-3.5 w-3.5"></svg>
                Copy
              </button>
            </div>
            <p class="text-xs text-muted-foreground">
              It is theirs alone — nobody else can spend it, and it is already filled in for them
              the next time they open the upgrade dialog. It is listed under Automatic Rules on
              the Promo codes page.
            </p>
          } @else {
            <p class="text-sm text-muted-foreground">
              No code could be issued. Open the Promo codes page to see whether one already
              exists for this account.
            </p>
          }
        </div>
      </div>
    }

    <app-alert-dialog [(open)]="confirmOpen">
      @if (pending(); as u) {
        <div appAlertDialogHeader>
          <h2 appAlertDialogTitle>{{ confirmTitle() }}</h2>
          <p appAlertDialogDescription>
            @if (weekState(u) === 'running') {
              {{ u.full_name || u.email }} loses their free week immediately and gets their
              half-price code instead. If their access was paid for rather than free, the
              purchase is left exactly as it is.
            } @else {
              {{ u.full_name || u.email }} has already had their free week. This issues the
              half-price code that follows it, or shows the one they already have.
            }
            This cannot hand anybody a second free week — the date it writes only ever moves
            backwards.
          </p>
        </div>
        <div appAlertDialogFooter>
          <button
            appAlertDialogCancel
            type="button"
            [disabled]="busyId() !== null"
            (click)="confirmOpen.set(false)"
          >
            Cancel
          </button>
          <button
            appAlertDialogAction
            type="button"
            [disabled]="busyId() !== null"
            (click)="endTrial(u)"
          >
            {{ busyId() !== null ? 'Working…' : confirmTitle() }}
          </button>
        </div>
      }
    </app-alert-dialog>
  `,
})
export class AdminTestersPage {
  private readonly admin = inject(AdminService);
  private readonly api = inject(ApiClient);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Check = Check;
  protected readonly Copy = Copy;
  protected readonly Eye = Eye;
  protected readonly FlaskConical = FlaskConical;
  protected readonly Gift = Gift;
  protected readonly Info = Info;
  protected readonly Search = Search;
  protected readonly TimerOff = TimerOff;
  protected readonly UserPlus = UserPlus;
  protected readonly Users = Users;
  protected readonly X = X;

  protected readonly MIN_SEARCH = MIN_SEARCH;
  protected readonly ROSTER_SIZE = ROSTER_SIZE;
  protected readonly skeletons = [1, 2, 3];

  protected readonly testers = signal<AdminUser[]>([]);
  protected readonly total = signal(0);
  protected readonly loading = signal(true);
  protected readonly truncated = computed(() => this.total() > this.testers().length);

  protected readonly query = signal('');
  protected readonly results = signal<AdminUser[]>([]);
  protected readonly searching = signal(false);

  /** The id currently being added, removed or ended; also the whole-page "one at a time" latch. */
  protected readonly busyId = signal<number | null>(null);

  /** The tester the confirmation is about, and whether it is showing. */
  protected readonly pending = signal<AdminUser | null>(null);
  protected readonly confirmOpen = signal(false);

  /** What the last End free week returned. Null until one has been pressed. */
  protected readonly result = signal<EndTrialResult | null>(null);

  protected readonly status = signal<PreviewStatus | null>(null);
  protected readonly statusLoading = signal(true);
  protected readonly features = computed(() => this.status()?.features ?? []);
  protected readonly bootstrapEmails = computed(() => this.status()?.bootstrap_emails ?? []);

  constructor() {
    this.loadRoster();
    this.loadStatus();
  }

  private loadRoster(): void {
    this.admin
      .getUsers({ is_preview: true, page: 1, page_size: ROSTER_SIZE })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.testers.set(res.items);
          this.total.set(res.total);
          this.loading.set(false);
        },
        error: () => this.loading.set(false),
      });
  }

  private loadStatus(): void {
    this.api
      .get<PreviewStatus>('/preview/status')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.status.set(res);
          this.statusLoading.set(false);
        },
        error: () => this.statusLoading.set(false),
      });
  }

  /**
   * One request per keystroke, the same as the Users page. The roster is tiny and the search is
   * the paginated list endpoint with a page size of eight, so debouncing would buy nothing that
   * the admin would notice.
   */
  protected onSearch(value: string): void {
    this.query.set(value);
    const term = value.trim();
    if (term.length < MIN_SEARCH) {
      this.results.set([]);
      this.searching.set(false);
      return;
    }
    this.searching.set(true);
    this.admin
      .getUsers({ search: term, page: 1, page_size: 8 })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          // Guard against an earlier request landing after a later one: the list endpoint has no
          // request id, so the typed term is the only thing that can identify a stale answer.
          if (this.query().trim() !== term) return;
          this.results.set(res.items);
          this.searching.set(false);
        },
        error: () => this.searching.set(false),
      });
  }

  protected add(user: AdminUser): void {
    this.setPreview(user, true);
  }

  protected remove(user: AdminUser): void {
    this.setPreview(user, false);
  }

  private setPreview(user: AdminUser, value: boolean): void {
    if (this.busyId() !== null) return;
    this.busyId.set(user.id);
    this.admin
      .updateUser(user.id, { is_preview: value })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.busyId.set(null);
          // The search results are patched in place rather than re-fetched: the admin is most
          // likely about to add a second person from the same list, and re-running the query
          // would scroll the row they just pressed out from under them.
          this.results.update((rows) => rows.map((r) => (r.id === updated.id ? updated : r)));
          this.toast.toast({
            title: value ? 'Added to the preview' : 'Removed from the preview',
            description: updated.email,
          });
          this.loadRoster();
        },
        error: (err: unknown) => {
          this.busyId.set(null);
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not update',
            description: apiErrorMessage(err, '') || undefined,
          });
        },
      });
  }

  protected roleLabel(role: UserRole): string {
    return ROLE_LABELS[role] ?? role;
  }

  protected roleClass(role: UserRole): string {
    return ROLE_COLORS[role] ?? '';
  }

  protected lastSeen(user: AdminUser): string {
    return dateTime(user.last_login_at);
  }

  /**
   * Whether this account has taken its free week, and whether the week is over.
   *
   * Read off `trial_redeemed_at` alone rather than off a subscription, because that is the field
   * the cap is enforced on and the only one the roster carries. A pupil who bought a plan during
   * their free week reads as "ended" here once the seven days are up even though they still have
   * access — which is correct for this column, since what it reports is the free week and not
   * what somebody paid for.
   */
  protected weekState(user: AdminUser): 'never' | 'running' | 'over' {
    if (!user.trial_redeemed_at) return 'never';
    const ends = new Date(user.trial_redeemed_at).getTime() + TRIAL_DAYS * DAY_MS;
    return ends > Date.now() ? 'running' : 'over';
  }

  protected weekEnds(user: AdminUser): string {
    if (!user.trial_redeemed_at) return '—';
    return date(new Date(new Date(user.trial_redeemed_at).getTime() + TRIAL_DAYS * DAY_MS).toISOString());
  }

  protected offerExpiry(value: string): string {
    return date(value);
  }

  /** The same words on the row button and on the confirming button, so they read as one action. */
  protected trialActionLabel(user: AdminUser): string {
    return this.weekState(user) === 'running' ? 'End free week' : 'Issue offer';
  }

  protected confirmTitle(): string {
    const u = this.pending();
    return u ? this.trialActionLabel(u) : '';
  }

  protected askEndTrial(user: AdminUser): void {
    if (this.busyId() !== null) return;
    this.pending.set(user);
    this.confirmOpen.set(true);
  }

  protected endTrial(user: AdminUser): void {
    if (this.busyId() !== null) return;
    this.busyId.set(user.id);
    this.admin
      .endTrial(user.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.busyId.set(null);
          this.confirmOpen.set(false);
          this.result.set(res);
          this.toast.toast({
            title: res.offer ? 'Free week ended, code issued' : 'Free week ended',
            description: res.offer ? res.offer.code : res.email,
          });
          // The roster is reloaded rather than patched: the row's Free week cell is computed from
          // `trial_redeemed_at`, which this request has just moved, and the answer does not carry
          // a whole user row to patch it with.
          this.loadRoster();
        },
        error: (err: unknown) => {
          this.busyId.set(null);
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not end the free week',
            description: apiErrorMessage(err, '') || undefined,
          });
        },
      });
  }

  protected copyCode(code: string): void {
    void navigator.clipboard.writeText(code);
    this.toast.toast({ title: 'Copied', description: code });
  }
}

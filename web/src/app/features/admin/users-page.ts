import { Component, computed, inject, input, output, signal, type OnInit } from '@angular/core';
import {
  Activity,
  BookUser,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Crown,
  FileText,
  GraduationCap,
  Mail,
  MoreHorizontal,
  Plus,
  School,
  Search,
  Shield,
  ShieldCheck,
  User as UserIcon,
  Users,
  Wallet,
  X,
  type IconNode,
} from 'lucide';
import {
  Badge,
  Button,
  CARD,
  DIALOG,
  DROPDOWN_MENU,
  Icon,
  Input,
  Label,
  Select,
  ToastService,
  type SelectOption,
} from '@ui';
import {
  AdminService,
  type AdminUser,
  type CreateUserData,
  type SubscriptionInfo,
  type UserListResponse,
  type UserRole,
} from '@core/admin';
import { TestService } from '@core/tests';
import type { Test } from '@core/exam/exam.types';
import { apiErrorMessage } from '@core/api/api-error';
import { cn } from '../../lib/utils';

/**
 * Port of frontend/src/pages/admin/UsersPage.tsx — `/admin/users`.
 *
 * One deviation, and it is only in the plumbing: the role cell used a shadcn `<Select>` whose
 * trigger rendered a `<RoleBadge>` instead of the selected label. This kit's `Select` is a
 * ControlValueAccessor that always draws the label, so the role cell is a dropdown menu wearing
 * the select trigger's classes — same box, same chevron, same badge, same four options.
 *
 * React Query re-keyed on `[page, search, roleFilter, statusFilter]`, so every keystroke in the
 * search box fired a request. That is reproduced rather than debounced: same traffic, same
 * behaviour.
 */

const PAGE_SIZE = 15;

const ROLE_COLORS: Record<UserRole, string> = {
  admin: 'bg-purple-100 text-purple-700 border-purple-200',
  teacher: 'bg-blue-100 text-blue-700 border-blue-200',
  student: 'bg-green-100 text-green-700 border-green-200',
  head_counselor: 'bg-orange-100 text-orange-700 border-orange-200',
  cashier: 'bg-teal-100 text-teal-700 border-teal-200',
  offline_teacher: 'bg-amber-100 text-amber-800 border-amber-200',
  manager: 'bg-sky-100 text-sky-700 border-sky-200',
  checker: 'bg-violet-100 text-violet-700 border-violet-200',
  head_manager: 'bg-indigo-100 text-indigo-700 border-indigo-200',
};

const ROLE_ICONS: Record<UserRole, IconNode> = {
  admin: ShieldCheck,
  teacher: Shield,
  student: UserIcon,
  head_counselor: BookUser,
  cashier: Wallet,
  offline_teacher: School,
  manager: Wallet,
  head_manager: Wallet,
  checker: School,
};

/** date-fns `format(d, 'MMM d, h:mm a')`. */
function dateTime(value: string): string {
  return new Date(value).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

/** date-fns `format(d, 'MMM d, yyyy')`. */
function longDate(value: string): string {
  return new Date(value).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function initial(user: AdminUser): string {
  return (user.full_name?.charAt(0) || user.email.charAt(0)).toUpperCase();
}

// ---------------------------------------------------------------------------------------------
// Manual premium grants
// ---------------------------------------------------------------------------------------------

type GrantPlan = 'free' | 'basic' | 'premium';

const PLAN_OPTIONS: SelectOption[] = [
  { value: 'premium', label: 'Premium' },
  { value: 'basic', label: 'Basic' },
  { value: 'free', label: 'Free — remove access' },
];

/** `null` months means "no expiry date at all", which the API stores as a null `expires_at`. */
const EXPIRY_PRESETS: ReadonlyArray<{ label: string; months: number | null }> = [
  { label: '1 month', months: 1 },
  { label: '3 months', months: 3 },
  { label: '6 months', months: 6 },
  { label: '1 year', months: 12 },
  { label: 'Never', months: null },
];

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

/** Calendar-month arithmetic that clamps, so 31 January plus one month is 28 February. */
function addMonths(base: Date, months: number): Date {
  const day = base.getDate();
  const shifted = new Date(base.getFullYear(), base.getMonth(), 1);
  shifted.setMonth(shifted.getMonth() + months);
  shifted.setDate(Math.min(day, daysInMonth(shifted.getFullYear(), shifted.getMonth())));
  return shifted;
}

/** `YYYY-MM-DD` in the admin's own timezone — what an `<input type="date">` reads and writes. */
function dateInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * The instant a grant dated `day` should die: the last second of that day *here*, as UTC.
 *
 * The date box hands over a bare day, and the API reads a bare day as its midnight — access
 * would end as the chosen day begins. Building the local end of day and letting `toISOString`
 * shift it also keeps the round trip honest: a date picked in Tashkent reads back as the same
 * date, rather than as the morning after.
 */
function endOfDayIso(day: string): string {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return new Date(year, month - 1, date, 23, 59, 59).toISOString();
}

/**
 * Give one account a paid plan without a payment ever existing.
 *
 * Until now the only writes that could produce a paid subscription were the two Payme callbacks,
 * so access sold at the desk — which is most of it — had no way into the database. This is the
 * admin-side counterpart: an email, a plan and a date.
 *
 * Opened from a row it knows the account, shows what that account has today and locks the email
 * box. Opened from the header it takes a typed email, which is how you hand access to someone
 * who is not on the page you happen to be looking at.
 */
@Component({
  selector: 'app-grant-premium-dialog',
  imports: [Button, Icon, Input, Label, Select, ...DIALOG],
  template: `
    <app-dialog [open]="true" (openChange)="onOpenChange($event)" class="max-w-md">
      <div appDialogHeader>
        <h2 appDialogTitle class="flex items-center gap-2">
          <svg [appIcon]="Crown" class="h-4 w-4"></svg>
          Give Premium
        </h2>
        <p appDialogDescription>{{ description }}</p>
      </div>

      <div class="space-y-4 py-2">
        <div class="space-y-2">
          <label appLabel for="grant-email">Email</label>
          <input
            appInput
            id="grant-email"
            type="email"
            placeholder="student&#64;example.com"
            [value]="email()"
            [readOnly]="locked()"
            [class]="locked() ? 'bg-muted' : ''"
            (input)="email.set($any($event.target).value)"
          />
        </div>

        @if (currentLine(); as line) {
          <p class="rounded-lg bg-muted/60 px-3 py-2 text-sm text-muted-foreground">{{ line }}</p>
        }

        <div class="space-y-2">
          <label appLabel for="grant-plan">Plan</label>
          <app-select
            id="grant-plan"
            [options]="planOptions"
            [value]="plan()"
            (valueChange)="setPlan($event)"
          />
        </div>

        @if (plan() !== 'free') {
          <div class="space-y-2">
            <label appLabel for="grant-expiry">Expires on</label>
            <div class="flex flex-wrap gap-2">
              @for (preset of presets; track preset.label) {
                <button
                  appButton
                  type="button"
                  size="sm"
                  [variant]="isPreset(preset.months) ? 'default' : 'outline'"
                  (click)="applyPreset(preset.months)"
                >
                  {{ preset.label }}
                </button>
              }
            </div>
            <input
              appInput
              id="grant-expiry"
              type="date"
              [value]="expiresOn()"
              (input)="expiresOn.set($any($event.target).value)"
            />
            <p class="text-xs text-muted-foreground">{{ expiryHint() }}</p>
          </div>
        }

        @if (resultLine(); as line) {
          <p class="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">
            {{ line }}
          </p>
        }
      </div>

      <div appDialogFooter>
        <button appButton variant="outline" (click)="closed.emit()">Close</button>
        <button appButton [disabled]="busy() || !email().trim()" (click)="submit()">
          {{ submitLabel() }}
        </button>
      </div>
    </app-dialog>
  `,
})
export class GrantPremiumDialog implements OnInit {
  /** Set when the dialog was opened from a user row; null when opened from the header. */
  readonly user = input<AdminUser | null>(null);
  readonly closed = output<void>();

  private readonly admin = inject(AdminService);
  private readonly toast = inject(ToastService);

  protected readonly Crown = Crown;
  protected readonly description =
    'Unlocks paid access for one account with no payment. This is how access sold in person gets into the system.';
  protected readonly planOptions = PLAN_OPTIONS;
  protected readonly presets = EXPIRY_PRESETS;

  protected readonly email = signal('');
  protected readonly locked = signal(false);
  protected readonly plan = signal<GrantPlan>('premium');
  protected readonly expiresOn = signal('');
  protected readonly busy = signal(false);
  protected readonly resultLine = signal<string | null>(null);
  private readonly current = signal<SubscriptionInfo | null>(null);

  protected readonly submitLabel = computed(() => {
    if (this.busy()) return 'Saving…';
    return this.plan() === 'free' ? 'Remove access' : 'Give access';
  });

  /** What the account has right now, so nobody overwrites a longer grant by accident. */
  protected readonly currentLine = computed(() => {
    const sub = this.current();
    if (!sub) return null;
    if (sub.plan === 'free') return 'Currently on the free plan.';
    const until = sub.expires_at ? `until ${longDate(sub.expires_at)}` : 'with no expiry';
    return `Currently ${sub.plan}, ${sub.status}, ${until}.`;
  });

  protected readonly expiryHint = computed(() => {
    const day = this.expiresOn();
    if (!day) return 'No date set — the grant will not expire on its own.';
    return `Access runs through the end of ${longDate(`${day}T12:00:00`)}.`;
  });

  ngOnInit(): void {
    const row = this.user();
    if (row) {
      this.email.set(row.email);
      this.locked.set(true);
      // The list endpoint carries no subscription, so ask for the one account being changed.
      this.admin.getUser(row.id).subscribe({ next: (full) => this.current.set(full.subscription) });
    }
    this.applyPreset(1);
  }

  protected onOpenChange(open: boolean): void {
    if (!open) this.closed.emit();
  }

  protected setPlan(value: string | null): void {
    this.plan.set((value ?? 'premium') as GrantPlan);
  }

  protected isPreset(months: number | null): boolean {
    return this.expiresOn() === (months === null ? '' : dateInputValue(addMonths(new Date(), months)));
  }

  protected applyPreset(months: number | null): void {
    this.expiresOn.set(months === null ? '' : dateInputValue(addMonths(new Date(), months)));
  }

  protected submit(): void {
    const plan = this.plan();
    const day = this.expiresOn();
    const expires_at = plan === 'free' || !day ? null : endOfDayIso(day);
    const email = this.email().trim();

    this.busy.set(true);
    this.resultLine.set(null);
    this.admin.grantSubscription({ email, plan, expires_at }).subscribe({
      next: (updated) => {
        this.busy.set(false);
        this.current.set(updated.subscription);
        const who = updated.full_name || updated.email;
        const line =
          plan === 'free'
            ? `Access removed from ${who}.`
            : `${who} now has ${plan}${expires_at ? ` until ${longDate(expires_at)}` : ', with no expiry'}.`;
        this.resultLine.set(line);
        this.toast.toast({ title: plan === 'free' ? 'Access removed' : 'Access granted', description: line });
      },
      error: (err: unknown) => {
        this.busy.set(false);
        this.toast.toast({
          variant: 'destructive',
          title: 'Could not change the subscription',
          description: apiErrorMessage(err, 'Xatolik yuz berdi'),
        });
      },
    });
  }
}

@Component({
  selector: 'app-role-badge',
  imports: [Badge, Icon],
  host: { class: 'contents' },
  template: `
    <span appBadge variant="outline" [class]="classes()">
      <svg [appIcon]="icon()" class="h-3 w-3"></svg>
      {{ role().replace('_', ' ') }}
    </span>
  `,
})
export class RoleBadge {
  readonly role = input.required<UserRole>();
  protected readonly icon = computed(() => ROLE_ICONS[this.role()]);
  protected readonly classes = computed(() => cn('gap-1 capitalize', ROLE_COLORS[this.role()]));
}

/**
 * The per-user mock-test access dialog. React mounted it only while `testAccessUser` was set and
 * unmounted it on close, so it always opens with fresh data — the parent's `@if` does the same.
 */
@Component({
  selector: 'app-user-test-access-dialog',
  imports: [Button, Icon, ...DIALOG],
  template: `
    <app-dialog [open]="true" (openChange)="onOpenChange($event)" class="max-w-md">
      <div appDialogHeader>
        <h2 appDialogTitle class="flex items-center gap-2">
          <svg [appIcon]="FileText" class="h-4 w-4"></svg>
          Mock Test Access
        </h2>
        <p appDialogDescription>
          Grant or revoke individual mock test access for <strong>{{ who() }}</strong>
        </p>
      </div>
      <div class="max-h-72 space-y-2 overflow-y-auto py-2">
        @if (loadingAccess()) {
          <p class="py-4 text-center text-sm text-muted-foreground">{{ loadingLabel }}</p>
        } @else if (mockTests().length === 0) {
          <p class="py-4 text-center text-sm text-muted-foreground">No mock tests found</p>
        } @else {
          @for (test of mockTests(); track test.id) {
            <div
              class="flex items-center justify-between rounded-lg px-2 py-1.5 hover:bg-muted/50"
            >
              <span class="text-sm font-medium">{{ test.title }}</span>
              <button
                appButton
                size="sm"
                [variant]="hasAccess(test.id) ? 'destructive' : 'default'"
                [disabled]="busy()"
                (click)="toggle(test.id)"
              >
                {{ hasAccess(test.id) ? 'Revoke' : 'Grant' }}
              </button>
            </div>
          }
        }
      </div>
      <div appDialogFooter>
        <button appButton variant="outline" (click)="closed.emit()">Close</button>
      </div>
    </app-dialog>
  `,
})
export class UserTestAccessDialog {
  readonly user = input.required<AdminUser>();
  readonly closed = output<void>();

  private readonly admin = inject(AdminService);
  private readonly tests = inject(TestService);
  private readonly toast = inject(ToastService);

  protected readonly FileText = FileText;
  protected readonly loadingLabel = 'Loading…';

  protected readonly mockTests = signal<Test[]>([]);
  protected readonly granted = signal<number[]>([]);
  protected readonly loadingAccess = signal(true);
  protected readonly busy = signal(false);

  protected readonly who = computed(() => this.user().full_name || this.user().email);
  private readonly grantedIds = computed(() => new Set(this.granted()));

  constructor() {
    this.tests.getMockCourseTests().subscribe({ next: (items) => this.mockTests.set(items) });
    this.loadAccess();
  }

  protected hasAccess(testId: number): boolean {
    return this.grantedIds().has(testId);
  }

  protected onOpenChange(open: boolean): void {
    if (!open) this.closed.emit();
  }

  protected toggle(testId: number): void {
    const has = this.hasAccess(testId);
    this.busy.set(true);
    const request$ = has
      ? this.admin.revokeUserTestAccess(this.user().id, testId)
      : this.admin.grantUserTestAccess(this.user().id, testId);
    request$.subscribe({
      next: () => {
        this.busy.set(false);
        this.loadAccess();
        this.toast.toast({ title: has ? 'Access revoked' : 'Access granted' });
      },
      error: (err: unknown) => {
        this.busy.set(false);
        this.toast.toast({
          variant: 'destructive',
          title: apiErrorMessage(err, 'Xatolik yuz berdi'),
        });
      },
    });
  }

  private loadAccess(): void {
    this.admin.getUserTestAccess(this.user().id).subscribe({
      next: (rows) => {
        this.granted.set(rows.map((r) => r.test_id));
        this.loadingAccess.set(false);
      },
      error: () => this.loadingAccess.set(false),
    });
  }
}

@Component({
  selector: 'app-admin-users-page',
  imports: [
    Badge,
    Button,
    GrantPremiumDialog,
    Icon,
    Input,
    Label,
    RoleBadge,
    Select,
    UserTestAccessDialog,
    ...CARD,
    ...DIALOG,
    ...DROPDOWN_MENU,
  ],
  host: { class: 'block' },
  template: `
    <div class="space-y-6">
      <!-- Header -->
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-2xl font-bold tracking-tight">User Management</h1>
          <p class="text-muted-foreground">Manage users, roles, and permissions</p>
        </div>
        <div class="flex items-center gap-2">
          <button
            appButton
            variant="outline"
            class="gap-2 border-amber-200 text-amber-700 hover:bg-amber-50"
            (click)="openGrant(null)"
          >
            <svg [appIcon]="Crown" class="h-4 w-4"></svg>
            Give Premium
          </button>
          <button
            appButton
            variant="outline"
            class="gap-2 border-blue-200 text-blue-700 hover:bg-blue-50"
            (click)="openAddTeacher()"
          >
            <svg [appIcon]="GraduationCap" class="h-4 w-4"></svg>
            Add Teacher
          </button>
          <button appButton class="gap-2" (click)="openAddUser()">
            <svg [appIcon]="Plus" class="h-4 w-4"></svg>
            Add User
          </button>
        </div>
      </div>

      <!-- Role stats -->
      <div class="grid grid-cols-3 gap-4">
        <div class="flex items-center gap-4 rounded-xl border p-4 bg-green-50 text-green-700 border-green-200">
          <div class="rounded-lg bg-white/60 p-2.5">
            <svg [appIcon]="UserIcon" class="h-5 w-5"></svg>
          </div>
          <div>
            <p class="text-2xl font-bold">{{ studentCount() }}</p>
            <p class="text-sm font-medium opacity-80">Students</p>
          </div>
        </div>
        <div class="flex items-center gap-4 rounded-xl border p-4 bg-blue-50 text-blue-700 border-blue-200">
          <div class="rounded-lg bg-white/60 p-2.5">
            <svg [appIcon]="GraduationCap" class="h-5 w-5"></svg>
          </div>
          <div>
            <p class="text-2xl font-bold">{{ teacherCount() }}</p>
            <p class="text-sm font-medium opacity-80">Teachers</p>
          </div>
        </div>
        <div class="flex items-center gap-4 rounded-xl border p-4 bg-purple-50 text-purple-700 border-purple-200">
          <div class="rounded-lg bg-white/60 p-2.5">
            <svg [appIcon]="ShieldCheck" class="h-5 w-5"></svg>
          </div>
          <div>
            <p class="text-2xl font-bold">{{ adminCount() }}</p>
            <p class="text-sm font-medium opacity-80">Admins</p>
          </div>
        </div>
      </div>

      <!-- Filters -->
      <div appCard>
        <div appCardContent class="pt-6">
          <div class="flex flex-col gap-4 sm:flex-row">
            <div class="relative flex-1">
              <svg
                [appIcon]="Search"
                class="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              ></svg>
              <input
                appInput
                class="pl-10"
                [placeholder]="searchPlaceholder"
                [value]="search()"
                (input)="setSearch($any($event.target).value)"
              />
            </div>
            <app-select
              class="w-40"
              placeholder="Role"
              [options]="roleFilterOptions"
              [value]="roleFilter()"
              (valueChange)="setRoleFilter($event)"
            />
            <app-select
              class="w-40"
              placeholder="Status"
              [options]="statusFilterOptions"
              [value]="statusFilter()"
              (valueChange)="setStatusFilter($event)"
            />
          </div>
        </div>
      </div>

      <!-- Users Table -->
      <div appCard>
        <div appCardHeader>
          <h2 appCardTitle class="flex items-center gap-2">
            <svg [appIcon]="Users" class="h-5 w-5"></svg>
            Users
            @if (usersData(); as data) {
              <span appBadge variant="secondary">{{ data.total }}</span>
            }
          </h2>
          <p appCardDescription>{{ countLabel() }}</p>
        </div>
        <div appCardContent class="p-0">
          <div class="overflow-x-auto">
            <table class="w-full">
              <thead class="border-y bg-muted/50">
                <tr>
                  <th
                    class="w-16 px-3 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    ID
                  </th>
                  <th
                    class="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    User
                  </th>
                  <th
                    class="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    Role
                  </th>
                  <th
                    class="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    Status
                  </th>
                  <th
                    class="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    Last Login
                  </th>
                  <th
                    class="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    Joined
                  </th>
                  <th
                    class="px-6 py-3 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y">
                @for (user of users(); track user.id) {
                  <tr class="transition-colors hover:bg-muted/30">
                    <td class="px-3 py-4">
                      <span
                        class="select-all rounded bg-muted px-2 py-1 font-mono text-xs font-bold text-muted-foreground"
                      >
                        #{{ user.id }}
                      </span>
                    </td>
                    <td class="px-6 py-4">
                      <div
                        class="flex cursor-pointer items-center gap-3 transition-opacity hover:opacity-80"
                        title="View profile"
                        (click)="profileUser.set(user)"
                      >
                        <div
                          class="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 font-medium text-primary"
                        >
                          {{ initialOf(user) }}
                        </div>
                        <div>
                          <div class="font-medium">{{ user.full_name || 'Unnamed' }}</div>
                          <div class="flex items-center gap-1 text-sm text-muted-foreground">
                            <svg [appIcon]="Mail" class="h-3 w-3"></svg>
                            {{ user.email }}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td class="px-6 py-4">
                      <app-dropdown-menu align="start" contentClass="w-40">
                        <button
                          appDropdownTrigger
                          type="button"
                          class="flex h-8 w-32 items-center justify-between whitespace-nowrap rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring"
                        >
                          <app-role-badge [role]="user.role" />
                          <svg [appIcon]="ChevronDown" class="h-4 w-4 opacity-50"></svg>
                        </button>
                        @for (option of roleOptions; track option.value) {
                          <button
                            appDropdownMenuItem
                            type="button"
                            (click)="changeRole(user, option.value)"
                          >
                            {{ option.label }}
                          </button>
                        }
                      </app-dropdown-menu>
                    </td>
                    <td class="px-6 py-4">
                      <span appBadge variant="outline" [class]="statusClass(user)">
                        @if (user.is_active) {
                          <svg [appIcon]="Check" class="h-3 w-3"></svg>
                          Active
                        } @else {
                          <svg [appIcon]="X" class="h-3 w-3"></svg>
                          Inactive
                        }
                      </span>
                      @if (user.is_preview) {
                        <span
                          appBadge
                          variant="outline"
                          class="ml-1 border-amber-500/40 text-amber-600 dark:text-amber-400"
                        >
                          Preview
                        </span>
                      }
                    </td>
                    <td class="px-6 py-4 text-sm text-muted-foreground">
                      @if (user.last_login_at; as lastLogin) {
                        <span class="flex items-center gap-1">
                          <svg [appIcon]="Activity" class="h-3 w-3"></svg>
                          {{ dateTime(lastLogin) }}
                        </span>
                      } @else {
                        <span class="text-muted-foreground/50">Never</span>
                      }
                    </td>
                    <td class="px-6 py-4 text-sm text-muted-foreground">
                      <span class="flex items-center gap-1">
                        <svg [appIcon]="Calendar" class="h-3 w-3"></svg>
                        {{ longDate(user.created_at) }}
                      </span>
                    </td>
                    <td class="px-6 py-4 text-right">
                      <app-dropdown-menu align="end">
                        <button appDropdownTrigger appButton variant="ghost" size="icon">
                          <svg [appIcon]="MoreHorizontal" class="h-4 w-4"></svg>
                        </button>
                        <div appDropdownMenuLabel>Actions</div>
                        <app-dropdown-menu-separator />
                        <button appDropdownMenuItem type="button" (click)="openGrant(user)">
                          <svg [appIcon]="Crown" class="mr-2 h-3 w-3"></svg>
                          Give Premium
                        </button>
                        <button
                          appDropdownMenuItem
                          type="button"
                          (click)="testAccessUser.set(user)"
                        >
                          <svg [appIcon]="FileText" class="mr-2 h-3 w-3"></svg>
                          Manage Test Access
                        </button>
                        <app-dropdown-menu-separator />
                        <button appDropdownMenuItem type="button" (click)="togglePreview(user)">
                          {{ user.is_preview ? 'Remove from' : 'Add to' }} Preview
                        </button>
                        <button appDropdownMenuItem type="button" (click)="toggleActive(user)">
                          {{ user.is_active ? 'Deactivate' : 'Activate' }} User
                        </button>
                        <button
                          appDropdownMenuItem
                          type="button"
                          class="text-destructive"
                          (click)="remove(user)"
                        >
                          Delete User
                        </button>
                      </app-dropdown-menu>
                    </td>
                  </tr>
                } @empty {
                  @if (!isLoading()) {
                    <tr>
                      <td colspan="6" class="px-6 py-12 text-center text-muted-foreground">
                        No users found
                      </td>
                    </tr>
                  }
                }
              </tbody>
            </table>
          </div>

          <!-- Pagination -->
          @if (totalPages() > 1) {
            <div class="flex items-center justify-between border-t px-6 py-4">
              <p class="text-sm text-muted-foreground">
                Page {{ page() }} of {{ totalPages() }}
              </p>
              <div class="flex gap-2">
                <button
                  appButton
                  variant="outline"
                  size="sm"
                  [disabled]="page() === 1"
                  (click)="goToPage(page() - 1)"
                >
                  <svg [appIcon]="ChevronLeft" class="mr-1 h-4 w-4"></svg>
                  Previous
                </button>
                <button
                  appButton
                  variant="outline"
                  size="sm"
                  [disabled]="page() === totalPages()"
                  (click)="goToPage(page() + 1)"
                >
                  Next
                  <svg [appIcon]="ChevronRight" class="ml-1 h-4 w-4"></svg>
                </button>
              </div>
            </div>
          }
        </div>
      </div>

      <!-- Create user dialog -->
      <app-dialog [(open)]="isCreateOpen">
        <div appDialogHeader>
          <h2 appDialogTitle>Create New User</h2>
          <p appDialogDescription>Add a new user to the platform</p>
        </div>
        <div class="space-y-4 py-4">
          <div class="space-y-2">
            <label appLabel for="email">Email</label>
            <input
              appInput
              id="email"
              type="email"
              placeholder="user&#64;example.com"
              [value]="newEmail()"
              (input)="newEmail.set($any($event.target).value)"
            />
          </div>
          <div class="space-y-2">
            <label appLabel for="password">Password</label>
            <input
              appInput
              id="password"
              type="password"
              placeholder="Minimum 8 characters"
              [value]="newPassword()"
              (input)="newPassword.set($any($event.target).value)"
            />
          </div>
          <div class="space-y-2">
            <label appLabel for="full_name">Full Name</label>
            <input
              appInput
              id="full_name"
              placeholder="John Doe"
              [value]="newFullName()"
              (input)="newFullName.set($any($event.target).value)"
            />
          </div>
          <div class="space-y-2">
            <label appLabel for="role">Role</label>
            <app-select
              id="role"
              [options]="roleOptions"
              [value]="newRole()"
              (valueChange)="setNewRole($event)"
            />
          </div>
        </div>
        <div appDialogFooter>
          <button appButton variant="outline" (click)="isCreateOpen.set(false)">Cancel</button>
          <button appButton [disabled]="creating()" (click)="create()">
            {{ creating() ? 'Creating...' : 'Create User' }}
          </button>
        </div>
      </app-dialog>

      <!-- Manual premium grant. Keyed so the header and a row open a freshly initialised dialog. -->
      @if (grantOpen()) {
        <app-grant-premium-dialog
          [user]="grantUser()"
          (closed)="grantOpen.set(false)"
        />
      }

      <!-- Per-user test access dialog -->
      @if (testAccessUser(); as accessUser) {
        <app-user-test-access-dialog
          [user]="accessUser"
          (closed)="testAccessUser.set(null)"
        />
      }

      <!-- User profile quick-view dialog -->
      @if (profileUser(); as shown) {
        <app-dialog [open]="true" (openChange)="onProfileOpenChange($event)" class="max-w-sm">
          <div appDialogHeader>
            <h2 appDialogTitle>{{ profileTitle }}</h2>
          </div>
          <div class="flex flex-col items-center gap-4 py-2">
            <div
              class="flex h-20 w-20 items-center justify-center rounded-full bg-primary/10 text-3xl font-bold text-primary"
            >
              {{ initialOf(shown) }}
            </div>
            <div class="w-full space-y-3 text-sm">
              <div class="flex items-start gap-3 rounded-lg bg-muted/50 p-3">
                <span class="w-24 shrink-0 text-muted-foreground">{{ fullNameLabel }}</span>
                <span class="break-all font-semibold">{{ shown.full_name || dash }}</span>
              </div>
              <div class="flex items-start gap-3 rounded-lg bg-muted/50 p-3">
                <span class="w-24 shrink-0 text-muted-foreground">Telefon</span>
                @if (shown.phone; as phone) {
                  <a [href]="'tel:' + phone" class="font-semibold text-primary hover:underline">
                    {{ phone }}
                  </a>
                } @else {
                  <span class="text-muted-foreground/60">{{ dash }}</span>
                }
              </div>
              <div class="flex items-start gap-3 rounded-lg bg-muted/50 p-3">
                <span class="w-24 shrink-0 text-muted-foreground">Email</span>
                <span class="break-all font-semibold">{{ shown.email }}</span>
              </div>
              <div class="flex items-start gap-3 rounded-lg bg-muted/50 p-3">
                <span class="w-24 shrink-0 text-muted-foreground">Rol</span>
                <app-role-badge [role]="shown.role" />
              </div>
            </div>
          </div>
        </app-dialog>
      }
    </div>
  `,
})
export class AdminUsersPage {
  private readonly admin = inject(AdminService);
  private readonly toast = inject(ToastService);

  protected readonly Activity = Activity;
  protected readonly Calendar = Calendar;
  protected readonly Check = Check;
  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronLeft = ChevronLeft;
  protected readonly ChevronRight = ChevronRight;
  protected readonly Crown = Crown;
  protected readonly FileText = FileText;
  protected readonly GraduationCap = GraduationCap;
  protected readonly Mail = Mail;
  protected readonly MoreHorizontal = MoreHorizontal;
  protected readonly Plus = Plus;
  protected readonly Search = Search;
  protected readonly ShieldCheck = ShieldCheck;
  protected readonly UserIcon = UserIcon;
  protected readonly Users = Users;
  protected readonly X = X;

  /** Strings with punctuation the template literal cannot hold inline. */
  protected readonly searchPlaceholder = 'Search by email or name...';
  protected readonly profileTitle = "Foydalanuvchi ma'lumotlari";
  protected readonly fullNameLabel = "To'liq ism";
  protected readonly dash = '—';

  protected readonly roleOptions: SelectOption[] = [
    { value: 'student', label: 'Student' },
    { value: 'teacher', label: 'Teacher' },
    { value: 'admin', label: 'Admin' },
    { value: 'checker', label: 'Checker / Content editor' },
    { value: 'head_counselor', label: 'Head Counselor' },
    { value: 'cashier', label: 'Cashier' },
    // Teaches an in-person class: Pro for as long as the role lasts, and every lesson open with no
    // homework gate (api/src/lib/offlineTeacher.ts). Uses the student area.
    { value: 'offline_teacher', label: 'Offline Teacher' },
    // The CRM at /kassa: a manager sees every pupil but only their own money; the head manager
    // sees all of it, sets the prices and opens managers' accounts.
    { value: 'manager', label: 'Manager' },
    { value: 'head_manager', label: 'Head Manager' },
  ];
  protected readonly roleFilterOptions: SelectOption[] = [
    { value: 'all', label: 'All Roles' },
    ...this.roleOptions,
  ];
  protected readonly statusFilterOptions: SelectOption[] = [
    { value: 'all', label: 'All Status' },
    { value: 'active', label: 'Active' },
    { value: 'inactive', label: 'Inactive' },
  ];

  protected readonly search = signal('');
  protected readonly roleFilter = signal('all');
  protected readonly statusFilter = signal('all');
  protected readonly page = signal(1);

  protected readonly isCreateOpen = signal(false);
  protected readonly grantOpen = signal(false);
  protected readonly grantUser = signal<AdminUser | null>(null);
  protected readonly testAccessUser = signal<AdminUser | null>(null);
  protected readonly profileUser = signal<AdminUser | null>(null);
  protected readonly creating = signal(false);

  protected readonly newEmail = signal('');
  protected readonly newPassword = signal('');
  protected readonly newFullName = signal('');
  protected readonly newRole = signal<UserRole>('student');
  private newIsVerified = false;

  protected readonly usersData = signal<UserListResponse | null>(null);
  protected readonly isLoading = signal(true);
  private readonly roleDist = signal<Record<string, number>>({});

  protected readonly users = computed(() => this.usersData()?.items ?? []);
  protected readonly totalPages = computed(() => this.usersData()?.total_pages ?? 1);
  protected readonly studentCount = computed(() => this.roleDist()['student'] ?? 0);
  protected readonly teacherCount = computed(() => this.roleDist()['teacher'] ?? 0);
  protected readonly adminCount = computed(() => this.roleDist()['admin'] ?? 0);
  protected readonly countLabel = computed(() =>
    this.isLoading()
      ? 'Loading users...'
      : `Showing ${this.users().length} of ${this.usersData()?.total ?? 0} users`,
  );

  constructor() {
    this.admin
      .getUserAnalytics(1)
      .subscribe({ next: (data) => this.roleDist.set(data.role_distribution ?? {}) });
    this.load();
  }

  protected initialOf(user: AdminUser): string {
    return initial(user);
  }

  protected dateTime(value: string): string {
    return dateTime(value);
  }

  protected longDate(value: string): string {
    return longDate(value);
  }

  protected statusClass(user: AdminUser): string {
    return cn(
      'gap-1',
      user.is_active
        ? 'bg-green-50 text-green-700 border-green-200'
        : 'bg-red-50 text-red-700 border-red-200',
    );
  }

  protected setSearch(value: string): void {
    this.search.set(value);
    this.page.set(1);
    this.load();
  }

  protected setRoleFilter(value: string | null): void {
    this.roleFilter.set(value ?? 'all');
    this.page.set(1);
    this.load();
  }

  protected setStatusFilter(value: string | null): void {
    this.statusFilter.set(value ?? 'all');
    this.page.set(1);
    this.load();
  }

  protected setNewRole(value: string | null): void {
    this.newRole.set((value ?? 'student') as UserRole);
  }

  protected goToPage(next: number): void {
    this.page.set(next);
    this.load();
  }

  protected onProfileOpenChange(open: boolean): void {
    if (!open) this.profileUser.set(null);
  }

  protected openAddUser(): void {
    this.resetForm('student', false);
    this.isCreateOpen.set(true);
  }

  /** The teacher shortcut pre-verifies the account; the plain "Add User" button does not. */
  protected openAddTeacher(): void {
    this.resetForm('teacher', true);
    this.isCreateOpen.set(true);
  }

  /** Null opens the dialog with an empty, typable email box; a row prefills and locks it. */
  protected openGrant(user: AdminUser | null): void {
    this.grantUser.set(user);
    this.grantOpen.set(true);
  }

  protected create(): void {
    const data: CreateUserData = {
      email: this.newEmail(),
      password: this.newPassword(),
      full_name: this.newFullName(),
      role: this.newRole(),
      is_active: true,
      is_verified: this.newIsVerified,
    };
    this.creating.set(true);
    this.admin.createUser(data).subscribe({
      next: () => {
        this.creating.set(false);
        this.isCreateOpen.set(false);
        this.resetForm('student', false);
        this.toast.toast({ title: 'User created successfully' });
        this.load();
      },
      error: (err: unknown) => {
        this.creating.set(false);
        this.toast.toast({
          variant: 'destructive',
          title: 'Failed to create user',
          description: apiErrorMessage(err, 'Xatolik yuz berdi'),
        });
      },
    });
  }

  protected changeRole(user: AdminUser, role: string): void {
    this.update(user.id, { role: role as UserRole });
  }

  protected toggleActive(user: AdminUser): void {
    this.update(user.id, { is_active: !user.is_active });
  }

  /**
   * Preview mode: let this account see work that is deployed but not released yet. Takes effect
   * on their next request — the API re-reads the user row every time — and on their next page
   * load in the browser, which re-reads the user at startup. Nobody has to sign out and in.
   */
  protected togglePreview(user: AdminUser): void {
    this.update(user.id, { is_preview: !user.is_preview });
  }

  /** Hard delete, exactly as before — the endpoint removes the row, it does not deactivate. */
  protected remove(user: AdminUser): void {
    this.admin.deleteUser(user.id).subscribe({
      next: () => {
        this.toast.toast({ title: 'User deleted permanently' });
        this.load();
      },
      error: (err: unknown) =>
        this.toast.toast({
          variant: 'destructive',
          title: 'Failed to delete user',
          description: apiErrorMessage(err, 'Xatolik yuz berdi'),
        }),
    });
  }

  private update(
    userId: number,
    data: { role?: UserRole; is_active?: boolean; is_preview?: boolean },
  ): void {
    this.admin.updateUser(userId, data).subscribe({
      next: () => {
        this.toast.toast({ title: 'User updated' });
        this.load();
      },
      error: (err: unknown) =>
        this.toast.toast({
          variant: 'destructive',
          title: 'Failed to update user',
          description: apiErrorMessage(err, 'Xatolik yuz berdi'),
        }),
    });
  }

  private resetForm(role: UserRole, isVerified: boolean): void {
    this.newEmail.set('');
    this.newPassword.set('');
    this.newFullName.set('');
    this.newRole.set(role);
    this.newIsVerified = isVerified;
  }

  private load(): void {
    const role = this.roleFilter();
    const status = this.statusFilter();
    if (this.usersData() === null) this.isLoading.set(true);
    this.admin
      .getUsers({
        page: this.page(),
        page_size: PAGE_SIZE,
        search: this.search() || undefined,
        role: role !== 'all' ? role : undefined,
        is_active: status === 'all' ? undefined : status === 'active',
      })
      .subscribe({
        next: (data) => {
          this.usersData.set(data);
          this.isLoading.set(false);
        },
        error: () => this.isLoading.set(false),
      });
  }
}

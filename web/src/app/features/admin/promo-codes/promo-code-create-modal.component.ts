import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  Banknote,
  Building2,
  Gift,
  Globe,
  Loader2,
  Lock,
  Percent,
  Shuffle,
  TriangleAlert,
  UserRound,
  Users,
} from 'lucide';
import {
  Badge,
  Button,
  DIALOG,
  Icon,
  Input,
  Label,
  RADIO_GROUP,
  Select,
  type SelectOption,
  Textarea,
  ToastService,
} from '@ui';
import { AdminService, type AdminCounselor, type AdminGroupOut } from '@core/admin';
import { PaymentService } from '@core/payments/payment.service';
import { apiErrorMessage } from '@core/api/api-error';
import { defaultEndLocal, fromTashkentLocal, isPast, toTashkentLocal } from '@lib/tashkent-time';
import { PromoCodeUserPickerComponent } from './promo-code-user-picker.component';
import {
  DEFAULT_TRIAL_DAYS,
  PROMO_LIMITS,
  PromoCodesService,
  SCOPE_LABELS,
  cheapestPriceSom,
  fixedAmountProblem,
  promoCodeViolations,
  randomPromoCode,
  targetDeleted,
  typeBadge,
} from './promo-codes.service';
import type {
  AdminPromoCode,
  PromoCodeCreateBody,
  PromoCodeFields,
  PromoCodeUpdateBody,
  PromoDiscountType,
  PromoScope,
  PromoTargetType,
} from './promo-codes.types';

/** The form's fields as it holds them: what the inputs show, before any parsing. */
interface FormState {
  code: string;
  type: PromoDiscountType;
  percent: string;
  amount: string;
  days: string;
  maxUses: string;
  perUser: string;
  audience: PromoTargetType;
  userId: number | null;
  userLabel: string | null;
  groupId: string | null;
  centreId: string | null;
  start: string;
  end: string;
  scope: PromoScope;
  description: string;
}

type FieldKey =
  'code' | 'value' | 'target' | 'max_uses' | 'per_user_limit' | 'window' | 'description';
type FormErrors = Partial<Record<FieldKey, string>>;

const TYPE_OPTIONS = [
  { value: 'percent' as PromoDiscountType, label: 'Percentage', icon: Percent },
  { value: 'fixed' as PromoDiscountType, label: 'Amount (UZS)', icon: Banknote },
  { value: 'trial' as PromoDiscountType, label: 'Free trial', icon: Gift },
];

const AUDIENCE_OPTIONS = [
  { value: 'public' as PromoTargetType, label: 'Everyone', icon: Globe },
  { value: 'user' as PromoTargetType, label: 'One pupil', icon: UserRound },
  { value: 'group' as PromoTargetType, label: 'A group', icon: Users },
  { value: 'centre' as PromoTargetType, label: 'A learning centre', icon: Building2 },
];

const SCOPE_OPTIONS: SelectOption[] = (['all', 'basic', 'premium'] as const).map((s) => ({
  value: s,
  label: SCOPE_LABELS[s],
}));

/** The one number a type asks for, and how the form talks about it. */
const VALUE_FIELDS: Record<
  PromoDiscountType,
  { label: string; suffix: string; min: number; max: number; blank: string }
> = {
  percent: {
    label: 'Discount',
    suffix: '%',
    ...PROMO_LIMITS.percent,
    blank: 'Enter the discount percentage',
  },
  fixed: {
    label: 'Amount off',
    suffix: 'UZS',
    ...PROMO_LIMITS.amountSom,
    blank: 'Enter the amount in UZS',
  },
  trial: {
    label: 'Free days',
    suffix: 'days',
    ...PROMO_LIMITS.durationDays,
    blank: 'Enter how many free days it gives',
  },
};

const TARGET_BLANK: Record<Exclude<PromoTargetType, 'public'>, string> = {
  user: 'Choose a pupil',
  group: 'Choose a group',
  centre: 'Choose a learning centre',
};

const TARGET_NOUN: Record<Exclude<PromoTargetType, 'public'>, string> = {
  user: 'pupil',
  group: 'group',
  centre: 'learning centre',
};

function isType(v: string | null): v is PromoDiscountType {
  return v === 'percent' || v === 'fixed' || v === 'trial';
}

function isAudience(v: string | null): v is PromoTargetType {
  return v === 'public' || v === 'user' || v === 'group' || v === 'centre';
}

function isScope(v: string | null): v is PromoScope {
  return v === 'all' || v === 'basic' || v === 'premium';
}

/** A typed whole number: null when blank, NaN when it is anything else. */
function whole(raw: string): number | null {
  const s = raw.trim();
  if (s === '') return null;
  return /^\d+$/.test(s) ? Number(s) : NaN;
}

/** The problem with one bounded number field, or null. `blank` is said when it is empty. */
function rangeProblem(raw: string, min: number, max: number, blank: string): string | null {
  const n = whole(raw);
  if (n === null) return blank;
  if (Number.isNaN(n) || n < min || n > max) {
    return (
      'Enter a whole number from ' +
      min.toLocaleString('en-US') +
      ' to ' +
      max.toLocaleString('en-US')
    );
  }
  return null;
}

function idOf(value: string | null): number | null {
  if (value === null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

/**
 * What the form shows for a code, or for a new one. Only the code's own type carries a value —
 * the other two keep their blanks (days its default), so switching type starts from nothing
 * rather than from the 0 or 100 the server stores in `discount_percent` for fixed and trial codes.
 */
function stateOf(code: AdminPromoCode | null): FormState {
  if (!code) {
    return {
      code: '',
      type: 'percent',
      percent: '',
      amount: '',
      days: String(DEFAULT_TRIAL_DAYS),
      maxUses: '1',
      perUser: '1',
      audience: 'public',
      userId: null,
      userLabel: null,
      groupId: null,
      centreId: null,
      start: '',
      end: defaultEndLocal(),
      scope: 'all',
      description: '',
    };
  }
  const t = code.target_type;
  const id = code.target_id;
  return {
    code: code.code,
    type: code.discount_type,
    percent: code.discount_type === 'percent' ? String(code.discount_percent) : '',
    amount:
      code.discount_type === 'fixed' && code.discount_amount_som !== null
        ? String(code.discount_amount_som)
        : '',
    // A trial with no stored length is left blank, as the server would refuse it too.
    days:
      code.discount_type === 'trial'
        ? code.duration_days !== null
          ? String(code.duration_days)
          : ''
        : String(DEFAULT_TRIAL_DAYS),
    // An uncapped (legacy) code is single-use, so it reads as 1; it is only sent if changed.
    maxUses: String(code.max_uses ?? 1),
    perUser: String(code.per_user_limit),
    audience: t,
    userId: t === 'user' ? id : null,
    userLabel: t === 'user' ? code.target_name : null,
    groupId: t === 'group' && id !== null ? String(id) : null,
    centreId: t === 'centre' && id !== null ? String(id) : null,
    start: toTashkentLocal(code.starts_at),
    end: toTashkentLocal(code.expires_at),
    scope: code.scope,
    description: code.description ?? '',
  };
}

function groupLabel(g: AdminGroupOut): string {
  let label = g.name;
  if (g.teacher_name) label += ' — ' + g.teacher_name;
  if (!g.is_active) label += ' (inactive)';
  return label;
}

function counselorLabel(c: AdminCounselor): string {
  let label =
    (c.full_name || c.email) +
    ' — ' +
    c.class_count +
    (c.class_count === 1 ? ' class' : ' classes');
  if (!c.is_active) label += ' (inactive)';
  return label;
}

type ListState = 'idle' | 'loading' | 'ready' | 'failed';

/**
 * Create and edit one admin promo code. `code` null is a new code; a code opens it for editing.
 *
 *   <app-promo-code-create-modal [(open)]="modalOpen" [code]="editing()" (saved)="upsert($event)" />
 *
 * The form holds every field as the text its input shows and parses on the way out, so a half-
 * typed number is an error under its field rather than a NaN in the body. `errors` repeats the
 * server's own rules — the ranges, `promoCodeViolations`, the fixed-amount ceiling and the
 * used-count floor — so Save is only offered for a body the server will take; a 400 it still
 * answers (a taken name, a target deleted meanwhile) is shown above the buttons.
 *
 * An edit sends only what changed. That is not an optimisation: a code in use refuses any change
 * to its name, type, value, plan or audience, and a fixed or trial code must never be sent a
 * `discount_percent`, which the server would keep as that code's percentage.
 *
 * On success it emits the server's answer, closes and toasts; the shell only upserts.
 */
@Component({
  selector: 'app-promo-code-create-modal',
  imports: [
    Badge,
    Button,
    Icon,
    Input,
    Label,
    Select,
    Textarea,
    ...DIALOG,
    ...RADIO_GROUP,
    PromoCodeUserPickerComponent,
  ],
  template: `
    <app-dialog [(open)]="open" class="max-h-[90vh] overflow-y-auto sm:max-w-xl">
      <div appDialogHeader>
        <h2 appDialogTitle class="flex flex-wrap items-center gap-2">
          {{ base() ? 'Edit promo code' : 'New promo code' }}
          @if (preview(); as b) {
            <span appBadge variant="outline" [class]="b.class">{{ b.label }}</span>
          }
        </h2>
        <p appDialogDescription>Pupils type the code at checkout. Dates are Tashkent time.</p>
      </div>

      @if (locked()) {
        <div
          class="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-300"
        >
          <svg [appIcon]="Lock" class="mt-0.5 h-4 w-4 shrink-0"></svg>
          <p>
            This code has already been used, so its name, type, value, plan and audience are fixed.
            The description, dates and limits can still change.
          </p>
        </div>
      }

      <div class="space-y-5">
        <!-- Code -->
        <div class="space-y-1.5">
          <label appLabel for="promo-code">Code</label>
          <div class="flex gap-2">
            <input
              appInput
              id="promo-code"
              class="font-mono uppercase tracking-widest"
              autocomplete="off"
              spellcheck="false"
              [attr.maxlength]="limits.codeLength"
              [placeholder]="base() ? '' : 'Leave empty to generate one'"
              [value]="codeText()"
              [disabled]="locked()"
              [attr.aria-invalid]="!!shown().code || null"
              (input)="onCodeInput($event)"
              (blur)="touch('code')"
            />
            <button
              appButton
              type="button"
              variant="outline"
              class="shrink-0 gap-1.5"
              [disabled]="locked()"
              (click)="randomize()"
            >
              <svg [appIcon]="Shuffle" class="h-4 w-4"></svg>
              Random
            </button>
          </div>
          @if (shown().code; as msg) {
            <p class="text-xs text-destructive">{{ msg }}</p>
          } @else {
            <p class="text-xs text-muted-foreground">
              Letters and digits; spaces are dropped and it is stored in capitals.
            </p>
          }
        </div>

        <!-- Type and value -->
        <div class="space-y-2">
          <p id="promo-type-label" class="text-sm font-medium leading-none">Type</p>
          <app-radio-group
            aria-labelledby="promo-type-label"
            class="grid-cols-1 sm:grid-cols-3"
            [value]="discountType()"
            [disabled]="locked()"
            (valueChange)="setType($event)"
          >
            @for (t of typeOptions; track t.value) {
              <label
                class="flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
                [class.border-primary]="discountType() === t.value"
                [class.cursor-pointer]="!locked()"
                [class.opacity-60]="locked() && discountType() !== t.value"
              >
                <button appRadioItem [value]="t.value"></button>
                <svg [appIcon]="t.icon" class="h-4 w-4 text-muted-foreground"></svg>
                {{ t.label }}
              </label>
            }
          </app-radio-group>

          <div class="space-y-1.5 pt-1">
            <label appLabel for="promo-value">{{ valueField().label }}</label>
            <div class="relative">
              <input
                appInput
                id="promo-value"
                type="number"
                inputmode="numeric"
                step="1"
                class="pr-14"
                [attr.min]="valueField().min"
                [attr.max]="valueField().max"
                [value]="valueRaw()"
                [disabled]="locked()"
                [attr.aria-invalid]="!!shown().value || null"
                (input)="setValueRaw(text($event))"
                (blur)="touch('value')"
              />
              <span
                class="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground"
              >
                {{ valueField().suffix }}
              </span>
            </div>
            @if (shown().value; as msg) {
              <p class="text-xs text-destructive">{{ msg }}</p>
            } @else {
              <p class="text-xs text-muted-foreground">{{ valueHint() }}</p>
            }
          </div>
        </div>

        <!-- Plan. The selects' ids are bound, not static: a static id would also land on the
             app-select host, and the label would point there instead of at the combobox. -->
        <div class="space-y-1.5">
          <label appLabel for="promo-scope">Plan</label>
          <app-select
            [id]="'promo-scope'"
            [options]="scopeOptions"
            [value]="scope()"
            [disabled]="locked()"
            (valueChange)="setScope($event)"
          />
          <p class="text-xs text-muted-foreground">{{ scopeHint() }}</p>
        </div>

        <!-- Audience -->
        <div class="space-y-2">
          <p id="promo-audience-label" class="text-sm font-medium leading-none">Who can use it</p>
          <app-radio-group
            aria-labelledby="promo-audience-label"
            class="grid-cols-2"
            [value]="audience()"
            [disabled]="locked()"
            (valueChange)="setAudience($event)"
          >
            @for (a of audienceOptions; track a.value) {
              <label
                class="flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
                [class.border-primary]="audience() === a.value"
                [class.cursor-pointer]="!locked()"
                [class.opacity-60]="locked() && audience() !== a.value"
              >
                <button appRadioItem [value]="a.value"></button>
                <svg [appIcon]="a.icon" class="h-4 w-4 text-muted-foreground"></svg>
                {{ a.label }}
              </label>
            }
          </app-radio-group>

          @switch (audience()) {
            @case ('user') {
              <div class="space-y-1.5 pt-1">
                <label appLabel for="promo-target">Pupil</label>
                <app-promo-code-user-picker
                  inputId="promo-target"
                  [(value)]="userId"
                  [(label)]="userLabel"
                  [disabled]="locked()"
                  [invalid]="!!shown().target"
                />
              </div>
            }
            @case ('group') {
              <div class="space-y-1.5 pt-1">
                <label appLabel for="promo-target">Group</label>
                <app-select
                  [id]="'promo-target'"
                  [options]="groupOptions()"
                  [placeholder]="listPlaceholder(groupsState(), 'Choose a group')"
                  [(value)]="groupId"
                  [disabled]="locked()"
                />
                <p class="text-xs text-muted-foreground">
                  The group's current members can use it; somebody who leaves the group cannot.
                </p>
              </div>
            }
            @case ('centre') {
              <div class="space-y-1.5 pt-1">
                <label appLabel for="promo-target">Learning centre</label>
                <app-select
                  [id]="'promo-target'"
                  [options]="centreOptions()"
                  [placeholder]="listPlaceholder(centresState(), 'Choose a head counselor')"
                  [(value)]="centreId"
                  [disabled]="locked()"
                />
                <p class="text-xs text-muted-foreground">
                  Every pupil in the counselor's active classes can use it.
                </p>
              </div>
            }
          }
          @if (shown().target; as msg) {
            <p class="text-xs text-destructive">{{ msg }}</p>
          }
          @if (targetGone(); as noun) {
            <p class="flex gap-1.5 text-xs text-amber-700 dark:text-amber-400">
              <svg [appIcon]="TriangleAlert" class="mt-px h-3.5 w-3.5 shrink-0"></svg>
              <span>
                The {{ noun }} this code was for has been deleted, so nobody can use it.
                {{
                  locked() ? 'Switch it off and make a new code instead.' : 'Choose another one.'
                }}
              </span>
            </p>
          }
        </div>

        <!-- Limits -->
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="space-y-1.5">
            <label appLabel for="promo-max-uses">Total uses</label>
            <input
              appInput
              id="promo-max-uses"
              type="number"
              inputmode="numeric"
              step="1"
              [attr.min]="limits.maxUses.min"
              [attr.max]="limits.maxUses.max"
              [value]="maxUsesRaw()"
              [attr.aria-invalid]="!!shown().max_uses || null"
              (input)="maxUsesRaw.set(text($event))"
              (blur)="touch('max_uses')"
            />
            @if (shown().max_uses; as msg) {
              <p class="text-xs text-destructive">{{ msg }}</p>
            } @else {
              <p class="text-xs text-muted-foreground">{{ usedHint() }}</p>
            }
          </div>
          <div class="space-y-1.5">
            <label appLabel for="promo-per-user">Uses per pupil</label>
            <input
              appInput
              id="promo-per-user"
              type="number"
              inputmode="numeric"
              step="1"
              [attr.min]="limits.perUserLimit.min"
              [attr.max]="limits.perUserLimit.max"
              [value]="perUserShown()"
              [disabled]="discountType() === 'trial'"
              [attr.aria-invalid]="!!shown().per_user_limit || null"
              (input)="perUserRaw.set(text($event))"
              (blur)="touch('per_user_limit')"
            />
            @if (shown().per_user_limit; as msg) {
              <p class="text-xs text-destructive">{{ msg }}</p>
            } @else if (discountType() === 'trial') {
              <p class="text-xs text-muted-foreground">A free trial is once per pupil, for life.</p>
            } @else {
              <p class="text-xs text-muted-foreground">No more than the total.</p>
            }
          </div>
        </div>

        <!-- Dates -->
        <div class="space-y-1.5">
          <div class="grid gap-4 sm:grid-cols-2">
            <div class="space-y-1.5">
              <label appLabel for="promo-start">
                Starts <span class="font-normal text-muted-foreground">(Asia/Tashkent)</span>
              </label>
              <input
                appInput
                id="promo-start"
                type="datetime-local"
                [value]="startLocal()"
                [attr.aria-invalid]="!!shown().window || null"
                (input)="startLocal.set(text($event))"
              />
            </div>
            <div class="space-y-1.5">
              <label appLabel for="promo-end">
                Ends <span class="font-normal text-muted-foreground">(Asia/Tashkent)</span>
              </label>
              <input
                appInput
                id="promo-end"
                type="datetime-local"
                [value]="endLocal()"
                [attr.aria-invalid]="!!shown().window || null"
                (input)="endLocal.set(text($event))"
              />
            </div>
          </div>
          @if (shown().window; as msg) {
            <p class="text-xs text-destructive">{{ msg }}</p>
          } @else if (endPassed()) {
            <p class="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
              <svg [appIcon]="TriangleAlert" class="h-3.5 w-3.5 shrink-0"></svg>
              That end date has already passed, so the code will not work.
            </p>
          } @else {
            <p class="text-xs text-muted-foreground">
              No start date: usable at once. No end date: it never expires.
            </p>
          }
        </div>

        <!-- Description -->
        <div class="space-y-1.5">
          <label appLabel for="promo-description">
            Description <span class="font-normal text-muted-foreground">(optional)</span>
          </label>
          <textarea
            appTextarea
            id="promo-description"
            rows="2"
            placeholder="Who it is for, where it was handed out"
            [attr.maxlength]="limits.descriptionLength"
            [value]="description()"
            (input)="description.set(text($event))"
            (blur)="touch('description')"
          ></textarea>
          @if (shown().description; as msg) {
            <p class="text-xs text-destructive">{{ msg }}</p>
          }
        </div>
      </div>

      @if (serverError(); as msg) {
        <div
          class="flex gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
        >
          <svg [appIcon]="TriangleAlert" class="mt-0.5 h-4 w-4 shrink-0"></svg>
          <p>{{ msg }}</p>
        </div>
      }

      <div appDialogFooter class="items-center gap-2 sm:gap-0">
        @if (pendingHint(); as hint) {
          <p class="mr-auto text-xs text-muted-foreground">{{ hint }}</p>
        }
        <button appButton type="button" variant="outline" appDialogClose>Cancel</button>
        <button appButton type="button" [disabled]="!canSave()" (click)="save()">
          @if (saving()) {
            <svg [appIcon]="Loader2" class="mr-2 h-4 w-4 animate-spin"></svg>
          }
          {{ base() ? 'Save changes' : 'Create code' }}
        </button>
      </div>
    </app-dialog>
  `,
})
export class PromoCodeCreateModalComponent {
  private readonly promo = inject(PromoCodesService);
  private readonly admin = inject(AdminService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly open = model(false);
  /** The code to edit, or null for a new one. Read when the dialog opens, never before. */
  readonly code = input<AdminPromoCode | null>(null);
  /** The server's answer to a create or an edit, for the shell to put into its list. */
  readonly saved = output<AdminPromoCode>();

  protected readonly Lock = Lock;
  protected readonly Shuffle = Shuffle;
  protected readonly Loader2 = Loader2;
  protected readonly TriangleAlert = TriangleAlert;
  protected readonly typeOptions = TYPE_OPTIONS;
  protected readonly audienceOptions = AUDIENCE_OPTIONS;
  protected readonly scopeOptions = SCOPE_OPTIONS;
  protected readonly limits = PROMO_LIMITS;

  /** The code the form was seeded from; null while creating. */
  protected readonly base = signal<AdminPromoCode | null>(null);
  /** The seeded values, which an edit diffs against. */
  private readonly initial = signal<FormState>(stateOf(null));

  protected readonly codeText = signal('');
  protected readonly discountType = signal<PromoDiscountType>('percent');
  protected readonly percentRaw = signal('');
  protected readonly amountRaw = signal('');
  protected readonly daysRaw = signal(String(DEFAULT_TRIAL_DAYS));
  protected readonly maxUsesRaw = signal('1');
  protected readonly perUserRaw = signal('1');
  protected readonly audience = signal<PromoTargetType>('public');
  protected readonly userId = signal<number | null>(null);
  protected readonly userLabel = signal<string | null>(null);
  protected readonly groupId = signal<string | null>(null);
  protected readonly centreId = signal<string | null>(null);
  protected readonly startLocal = signal('');
  protected readonly endLocal = signal('');
  protected readonly scope = signal<PromoScope>('all');
  protected readonly description = signal('');

  protected readonly saving = signal(false);
  protected readonly serverError = signal<string | null>(null);
  /** Fields whose "still empty" message may show: left once, or edited. */
  private readonly touched = signal<ReadonlySet<FieldKey>>(new Set());

  private readonly groups = signal<AdminGroupOut[] | null>(null);
  protected readonly groupsState = signal<ListState>('idle');
  private readonly centres = signal<AdminCounselor[] | null>(null);
  protected readonly centresState = signal<ListState>('idle');

  /**
   * The id the open dialog was seeded for (null for a new code); undefined while closed. A
   * re-emitted `code` with the same id — the shell upserting its list — must not wipe the form.
   */
  private seededFor: number | null | undefined = undefined;
  /** Bumped on every reseed, so an answer to an earlier form cannot close or mark a later one. */
  private generation = 0;

  /** Once in use, the server refuses any change to the name, type, value, plan or audience. */
  protected readonly locked = computed(() => !!this.base()?.in_use);

  // ------------------------------------------------------------------ parsed values

  protected readonly valueField = computed(() => VALUE_FIELDS[this.discountType()]);
  protected readonly valueRaw = computed(() => {
    switch (this.discountType()) {
      case 'fixed':
        return this.amountRaw();
      case 'trial':
        return this.daysRaw();
      default:
        return this.percentRaw();
    }
  });
  private readonly valueN = computed(() => whole(this.valueRaw()));
  private readonly maxUsesN = computed(() => whole(this.maxUsesRaw()));
  /** A trial code is once per pupil whatever the field said before the type changed. */
  protected readonly perUserShown = computed(() =>
    this.discountType() === 'trial' ? '1' : this.perUserRaw(),
  );
  private readonly perUserN = computed(() => whole(this.perUserShown()));

  private readonly targetId = computed<number | null>(() => {
    switch (this.audience()) {
      case 'user':
        return this.userId();
      case 'group':
        return idOf(this.groupId());
      case 'centre':
        return idOf(this.centreId());
      default:
        return null;
    }
  });

  /** Same audience and id as the stored code. The server does not re-judge a kept target. */
  private readonly targetKept = computed(() => {
    const base = this.base();
    return !!base && base.target_type === this.audience() && base.target_id === this.targetId();
  });

  /**
   * The instants as they would be stored. An untouched date is the stored one exactly: the input
   * holds minutes only, and re-deriving it could move a 23:59:59 end across a start.
   */
  private readonly startIso = computed(() => {
    const base = this.base();
    if (base && this.startLocal() === this.initial().start) return base.starts_at;
    return fromTashkentLocal(this.startLocal());
  });
  private readonly endIso = computed(() => {
    const base = this.base();
    if (base && this.endLocal() === this.initial().end) return base.expires_at;
    return fromTashkentLocal(this.endLocal());
  });

  private readonly maxUsesChanged = computed(() => this.maxUsesRaw() !== this.initial().maxUses);

  // ------------------------------------------------------------------ validation

  /** Every problem, keyed by the field it belongs under. Empty means the server will take it. */
  protected readonly errors = computed<FormErrors>(() => {
    const e: FormErrors = {};
    const base = this.base();
    const init = this.initial();
    const type = this.discountType();

    const code = this.codeText();
    if (base && code === '') e.code = 'The code cannot be empty';
    else if (code.length > PROMO_LIMITS.codeLength)
      e.code = 'At most ' + PROMO_LIMITS.codeLength + ' characters';

    const field = this.valueField();
    const valueProblem = rangeProblem(this.valueRaw(), field.min, field.max, field.blank);
    if (valueProblem) e.value = valueProblem;

    const audience = this.audience();
    if (audience !== 'public' && this.targetId() === null && !this.targetKept()) {
      e.target = TARGET_BLANK[audience];
    }

    const maxProblem = rangeProblem(
      this.maxUsesRaw(),
      PROMO_LIMITS.maxUses.min,
      PROMO_LIMITS.maxUses.max,
      'Enter how many times it can be used in total',
    );
    if (maxProblem) e.max_uses = maxProblem;

    const perUserProblem = rangeProblem(
      this.perUserShown(),
      PROMO_LIMITS.perUserLimit.min,
      PROMO_LIMITS.perUserLimit.max,
      'Enter how many times one pupil can use it',
    );
    if (perUserProblem) e.per_user_limit = perUserProblem;

    if (this.description().trim().length > PROMO_LIMITS.descriptionLength) {
      e.description = 'At most ' + PROMO_LIMITS.descriptionLength + ' characters';
    }

    // The cross-field rules, on the values the server would end up with.
    const value = this.valueN();
    const fields: PromoCodeFields = {
      discount_type: type,
      discount_percent: type === 'percent' ? value : null,
      discount_amount_som: type === 'fixed' ? value : null,
      duration_days: type === 'trial' ? value : null,
      starts_at: this.startIso(),
      expires_at: this.endIso(),
      max_uses: base && !this.maxUsesChanged() ? base.max_uses : this.maxUsesN(),
      per_user_limit: this.perUserN() ?? undefined,
      target_type: audience,
      target_id: this.targetId(),
    };
    for (const v of promoCodeViolations(fields)) {
      // The missing-value and missing-target cases are already said above, in plainer words.
      if (v.missing) continue;
      if (v.field === 'per_user_limit') e.per_user_limit ??= v.message;
      else if (v.field === 'starts_at') e.window ??= v.message;
    }

    // Judged on an edit only when the price question changed, as the server does.
    const amountChanged = whole(this.amountRaw()) !== whole(init.amount);
    if (
      type === 'fixed' &&
      !e.value &&
      (!base || type !== init.type || amountChanged || this.scope() !== init.scope)
    ) {
      const problem = fixedAmountProblem(this.scope(), value);
      if (problem) e.value = problem;
    }

    if (base && !e.max_uses && this.maxUsesChanged()) {
      const max = this.maxUsesN() ?? 1;
      if (max < base.used_count) {
        const times = base.used_count === 1 ? 'once' : base.used_count + ' times';
        e.max_uses =
          'This code has already been used ' +
          times +
          ', so its total number of uses cannot be set below ' +
          base.used_count;
      }
    }

    return e;
  });

  /** Blank-field errors wait until the field has been visited; every other error shows at once. */
  private readonly blankFields = computed(() => {
    const out = new Set<FieldKey>();
    if (this.valueRaw().trim() === '') out.add('value');
    if (this.maxUsesRaw().trim() === '') out.add('max_uses');
    if (this.perUserShown().trim() === '') out.add('per_user_limit');
    if (this.audience() !== 'public' && this.targetId() === null) out.add('target');
    return out;
  });

  protected readonly shown = computed<FormErrors>(() => {
    const all = this.errors();
    const blank = this.blankFields();
    const touched = this.touched();
    const out: FormErrors = {};
    for (const key of Object.keys(all) as FieldKey[]) {
      if (!blank.has(key) || touched.has(key)) out[key] = all[key];
    }
    return out;
  });

  /** Why Save is off when no field says so yet: the first error still waiting for a visit. */
  protected readonly pendingHint = computed(() => {
    const all = this.errors();
    const shown = this.shown();
    const waiting = (Object.keys(all) as FieldKey[]).find((k) => !shown[k]);
    return waiting ? (all[waiting] ?? null) : null;
  });

  // ------------------------------------------------------------------ bodies

  private readonly createBody = computed<PromoCodeCreateBody>(() => {
    const type = this.discountType();
    const audience = this.audience();
    const body: PromoCodeCreateBody = {
      code: this.codeText() || null,
      description: this.description().trim() || null,
      discount_type: type,
      max_uses: this.maxUsesN(),
      per_user_limit: this.perUserN() ?? 1,
      scope: this.scope(),
      target_type: audience,
      target_id: audience === 'public' ? null : this.targetId(),
      starts_at: fromTashkentLocal(this.startLocal()),
      expires_at: fromTashkentLocal(this.endLocal()),
    };
    // Only the chosen type's number: the server reads discount_percent only on a percentage code.
    if (type === 'percent') body.discount_percent = this.valueN();
    else if (type === 'fixed') body.discount_amount_som = this.valueN();
    else body.duration_days = this.valueN();
    return body;
  });

  /**
   * What changed since the form was seeded, and nothing else. A type change sends the new
   * type's number along with it; `discount_percent` is only ever sent to a percentage code.
   */
  protected readonly editBody = computed<PromoCodeUpdateBody>(() => {
    const base = this.base();
    if (!base) return {};
    const init = this.initial();
    const body: PromoCodeUpdateBody = {};
    const type = this.discountType();
    const typeChanged = type !== init.type;

    if (this.codeText() !== init.code) body.code = this.codeText();
    if (typeChanged) body.discount_type = type;
    if (type === 'percent') {
      if (typeChanged || whole(this.percentRaw()) !== whole(init.percent))
        body.discount_percent = this.valueN();
    } else if (type === 'fixed') {
      if (typeChanged || whole(this.amountRaw()) !== whole(init.amount))
        body.discount_amount_som = this.valueN();
    } else if (typeChanged || whole(this.daysRaw()) !== whole(init.days)) {
      body.duration_days = this.valueN();
    }
    if (this.scope() !== init.scope) body.scope = this.scope();

    if (!this.targetKept()) {
      body.target_type = this.audience();
      body.target_id = this.audience() === 'public' ? null : this.targetId();
    }

    const description = this.description().trim();
    if (description !== init.description.trim()) body.description = description || null;
    if (this.startLocal() !== init.start) body.starts_at = fromTashkentLocal(this.startLocal());
    if (this.endLocal() !== init.end) body.expires_at = fromTashkentLocal(this.endLocal());
    if (this.maxUsesChanged()) body.max_uses = this.maxUsesN();
    const perUser = this.perUserN();
    if (perUser !== null && perUser !== whole(init.perUser)) body.per_user_limit = perUser;
    return body;
  });

  protected readonly canSave = computed(
    () =>
      !this.saving() &&
      Object.keys(this.errors()).length === 0 &&
      (!this.base() || Object.keys(this.editBody()).length > 0),
  );

  // ------------------------------------------------------------------ hints

  protected readonly preview = computed(() => {
    const value = this.valueN();
    if (value === null || this.errors().value) return null;
    const type = this.discountType();
    return typeBadge({
      discount_type: type,
      discount_percent: type === 'percent' ? value : 0,
      discount_amount_som: type === 'fixed' ? value : null,
      duration_days: type === 'trial' ? value : null,
    });
  });

  protected readonly valueHint = computed(() => {
    switch (this.discountType()) {
      case 'fixed':
        return (
          "Taken off the plan's price. Less than " +
          cheapestPriceSom(this.scope()).toLocaleString('en-US') +
          ' UZS for ' +
          SCOPE_LABELS[this.scope()] +
          '.'
        );
      case 'trial':
        return "Free access, no payment. It uses up the pupil's one free trial.";
      default:
        return 'Taken off the plan price at checkout.';
    }
  });

  protected readonly scopeHint = computed(() => {
    if (this.discountType() === 'trial') {
      return this.scope() === 'premium'
        ? 'The trial gives Pro.'
        : 'The trial gives Standard. Choose Pro to give Pro instead.';
    }
    return this.scope() === 'all'
      ? 'Works on any paid plan.'
      : 'Works on ' + SCOPE_LABELS[this.scope()] + ' only.';
  });

  protected readonly usedHint = computed(() => {
    const base = this.base();
    if (!base) return 'How many times it can be used across all pupils.';
    return 'Used ' + base.used_count + (base.used_count === 1 ? ' time' : ' times') + ' so far.';
  });

  protected readonly endPassed = computed(() => isPast(this.endIso()));

  /** The noun for a stored target that has since been deleted, while it is still the choice. */
  protected readonly targetGone = computed(() => {
    const base = this.base();
    if (!base || !targetDeleted(base) || !this.targetKept() || base.target_type === 'public')
      return null;
    return TARGET_NOUN[base.target_type];
  });

  // ------------------------------------------------------------------ target lists

  protected readonly groupOptions = computed<SelectOption[]>(() => {
    const list = this.groups() ?? [];
    const options: SelectOption[] = list.map((g) => ({
      value: String(g.id),
      label: groupLabel(g),
    }));
    // An archived group is not listed; the code's own must still read as its name.
    const base = this.base();
    if (
      base?.target_type === 'group' &&
      base.target_id !== null &&
      !list.some((g) => g.id === base.target_id)
    ) {
      const name = base.target_name ?? 'Group #' + base.target_id;
      options.unshift({
        value: String(base.target_id),
        label: this.groups() === null ? name : name + ' (archived)',
      });
    }
    return options;
  });

  protected readonly centreOptions = computed<SelectOption[]>(() => {
    const list = this.centres() ?? [];
    const options: SelectOption[] = list.map((c) => ({
      value: String(c.id),
      label: counselorLabel(c),
    }));
    const base = this.base();
    if (
      base?.target_type === 'centre' &&
      base.target_id !== null &&
      !list.some((c) => c.id === base.target_id)
    ) {
      options.unshift({
        value: String(base.target_id),
        label: base.target_name ?? 'Counselor #' + base.target_id,
      });
    }
    return options;
  });

  constructor() {
    inject(PaymentService).loadPrices();
    // Seeded when the dialog opens, and again only if it is pointed at a different code.
    effect(() => {
      const open = this.open();
      const code = this.code();
      untracked(() => {
        if (!open) {
          this.seededFor = undefined;
          return;
        }
        const id = code?.id ?? null;
        if (this.seededFor === id) return;
        this.seededFor = id;
        this.reset(code);
      });
    });
  }

  private reset(code: AdminPromoCode | null): void {
    const s = stateOf(code);
    this.generation++;
    this.base.set(code);
    this.initial.set(s);
    this.codeText.set(s.code);
    this.discountType.set(s.type);
    this.percentRaw.set(s.percent);
    this.amountRaw.set(s.amount);
    this.daysRaw.set(s.days);
    this.maxUsesRaw.set(s.maxUses);
    this.perUserRaw.set(s.perUser);
    this.audience.set(s.audience);
    this.userId.set(s.userId);
    this.userLabel.set(s.userLabel);
    this.groupId.set(s.groupId);
    this.centreId.set(s.centreId);
    this.startLocal.set(s.start);
    this.endLocal.set(s.end);
    this.scope.set(s.scope);
    this.description.set(s.description);
    this.touched.set(new Set());
    this.saving.set(false);
    this.serverError.set(null);
    this.loadTargets(s.audience);
  }

  // ------------------------------------------------------------------ template handlers

  protected text(event: Event): string {
    return (event.target as HTMLInputElement | HTMLTextAreaElement).value;
  }

  protected touch(key: FieldKey): void {
    if (this.touched().has(key)) return;
    this.touched.update((set) => new Set(set).add(key));
  }

  /** Capitals and no spaces, as the server stores it — shown so while it is typed. */
  protected onCodeInput(event: Event): void {
    const el = event.target as HTMLInputElement;
    const cleaned = el.value.toUpperCase().replace(/\s+/g, '');
    if (cleaned !== el.value) el.value = cleaned;
    this.codeText.set(cleaned);
  }

  protected randomize(): void {
    this.codeText.set(randomPromoCode());
  }

  protected setType(value: string | null): void {
    if (!isType(value)) return;
    this.discountType.set(value);
    if (value === 'trial' && this.daysRaw().trim() === '')
      this.daysRaw.set(String(DEFAULT_TRIAL_DAYS));
  }

  protected setValueRaw(value: string): void {
    switch (this.discountType()) {
      case 'fixed':
        this.amountRaw.set(value);
        break;
      case 'trial':
        this.daysRaw.set(value);
        break;
      default:
        this.percentRaw.set(value);
    }
  }

  protected setScope(value: string | null): void {
    if (isScope(value)) this.scope.set(value);
  }

  protected setAudience(value: string | null): void {
    if (!isAudience(value)) return;
    this.audience.set(value);
    this.loadTargets(value);
  }

  protected listPlaceholder(state: ListState, ready: string): string {
    if (state === 'loading' || state === 'idle') return 'Loading…';
    if (state === 'failed') return 'Could not load the list';
    return ready;
  }

  // ------------------------------------------------------------------ saving

  protected save(): void {
    if (!this.canSave()) return;
    const base = this.base();
    const generation = this.generation;
    this.saving.set(true);
    this.serverError.set(null);
    const request = base
      ? this.promo.update(base.id, this.editBody())
      : this.promo.create(this.createBody());
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (result) => {
        // The code exists either way, so the shell hears of it even if the form has moved on.
        this.saved.emit(result);
        if (generation !== this.generation) return;
        this.saving.set(false);
        this.open.set(false);
        this.toast.toast({
          title: base ? 'Changes saved' : 'Promo code created',
          description: result.code,
        });
      },
      error: (err: unknown) => {
        const message = apiErrorMessage(err, 'Could not save the promo code');
        const stale = generation !== this.generation;
        // Closed, or closed and reopened, while it was saving: the box above the buttons is
        // not on screen or belongs to another form now, so the failure is said in a toast.
        if (stale || !this.open())
          this.toast.toast({
            title: 'Could not save the promo code',
            description: message,
            variant: 'destructive',
          });
        if (stale) return;
        this.saving.set(false);
        this.serverError.set(message);
      },
    });
  }

  // ------------------------------------------------------------------ target lists

  /** The lists load the first time their audience is chosen, and are kept for later opens. */
  private loadTargets(audience: PromoTargetType): void {
    if (
      audience === 'group' &&
      (this.groupsState() === 'idle' || this.groupsState() === 'failed')
    ) {
      this.groupsState.set('loading');
      this.admin
        .listAllGroups()
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (list) => {
            this.groups.set(list);
            this.groupsState.set('ready');
          },
          error: () => this.groupsState.set('failed'),
        });
    }
    if (
      audience === 'centre' &&
      (this.centresState() === 'idle' || this.centresState() === 'failed')
    ) {
      this.centresState.set('loading');
      this.admin
        .listCounselors()
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (list) => {
            this.centres.set(list);
            this.centresState.set('ready');
          },
          error: () => this.centresState.set('failed'),
        });
    }
  }
}

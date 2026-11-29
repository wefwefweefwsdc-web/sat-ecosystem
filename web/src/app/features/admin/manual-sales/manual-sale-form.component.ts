import { HttpErrorResponse } from '@angular/common/http';
import {
  Component,
  DestroyRef,
  type WritableSignal,
  computed,
  effect,
  inject,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  Banknote,
  CreditCard,
  Info,
  Landmark,
  Loader2,
  RefreshCw,
  Smartphone,
  TriangleAlert,
  UserPlus,
  UserRound,
} from 'lucide';
import { Button, DIALOG, Icon, Input, Label, RADIO_GROUP, TABS } from '@ui';
import { ToastService } from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { PaymentService, TIER_PRICES } from '@core/payments/payment.service';
import {
  addDaysDate,
  addMonthsDate,
  daysBetweenDates,
  formatTashkent,
  isPast,
  todayTashkentDate,
} from '@lib/tashkent-time';
import {
  METHOD_LABELS,
  ManualSalesService,
  PLAN_LABELS,
  UZ_REGIONS,
  formatPhone,
  formatSom,
  normalizePhone,
} from './manual-sales.service';
import {
  MANUAL_SALE_LIMITS,
  type ManualSaleConflict,
  type ManualSaleConflictCode,
  type ManualSaleCreateBody,
  type ManualSaleCreateResult,
  type ManualSaleMethod,
  type ManualSalePlan,
  type PupilProfile,
} from './manual-sales.types';
import { PupilPickerComponent } from './pupil-picker.component';

type Mode = 'new' | 'existing';

type FieldKey =
  | 'pupil'
  | 'full_name'
  | 'phone'
  | 'phone_2'
  | 'email'
  | 'region'
  | 'district'
  | 'school'
  | 'plan'
  | 'amount'
  | 'method'
  | 'receipt'
  | 'promo'
  | 'start'
  | 'end';

/** The fields typed as text, which the template sets through one handler. */
type TextKey = Exclude<FieldKey, 'pupil' | 'plan' | 'method'>;

/** The fields a picked pupil fills in from their profile. */
type PrefillKey = 'full_name' | 'phone' | 'region' | 'district' | 'school';

type FormErrors = Partial<Record<FieldKey, string>>;

/** `GET /users/:id` for the picked pupil. `missing` is a 404, which blocks the sale. */
type PupilState = 'idle' | 'loading' | 'failed' | 'missing' | 'ready';

/** The body's names, as a 422's `loc` spells them, onto the form's fields. */
const SERVER_FIELDS: Readonly<Record<string, FieldKey>> = {
  user_id: 'pupil',
  full_name: 'full_name',
  phone: 'phone',
  phone_2: 'phone_2',
  email: 'email',
  region: 'region',
  district: 'district',
  school_or_center: 'school',
  plan: 'plan',
  amount_uzs: 'amount',
  payment_method: 'method',
  receipt_or_transaction_id: 'receipt',
  promo_code: 'promo',
  start_date: 'start',
  end_date: 'end',
};

/**
 * A 409 stands until one of the fields that could settle it is edited. The server checks only
 * `phone` for PHONE_TAKEN, so the second number cannot settle it; picking another pupil can,
 * because the check skips the account the phone is being sold to.
 */
const CONFLICT_FIELDS: Readonly<Record<ManualSaleConflictCode, readonly FieldKey[]>> = {
  EMAIL_TAKEN: ['email'],
  PHONE_TAKEN: ['phone', 'pupil'],
  OVERLAP: ['start', 'end', 'plan', 'pupil'],
  TIER_CONFLICT: ['plan', 'pupil'],
  ALREADY_UNLIMITED: ['pupil'],
};

const PREFILL_KEYS: readonly PrefillKey[] = ['full_name', 'phone', 'region', 'district', 'school'];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The contract's own words, so the form and a 422 say the same thing. */
const PHONE_ERROR =
  "Telefon raqami noto'g'ri: 9 ta raqam, 998 bilan 12 ta yoki xalqaro raqam kiriting";

/** Status 0 or a 5xx: the sale may or may not have been written, and only a replay can tell. */
const NO_ANSWER =
  "Server javob bermadi. «Saqlash»ni qayta bosing — sotuv ikki marta yozilmaydi.";
/** The same, once the form is closed: reopening makes a new request id, so a retry is not a replay. */
const NO_ANSWER_CLOSED =
  "Server javob bermadi. Sotuv saqlangan-saqlanmaganini jadvaldan tekshiring.";

const MONTH_PRESETS: readonly number[] = [1, 3, 6, 12];

/** A function so the live prices (TIER_PRICES reads a signal) reach the options. */
function planOptions(): readonly { value: ManualSalePlan; label: string; price: string }[] {
  return [
    { value: 'basic', label: PLAN_LABELS.basic, price: formatSom(TIER_PRICES.basic) + ' / oy' },
    { value: 'premium', label: PLAN_LABELS.premium, price: formatSom(TIER_PRICES.premium) + ' / oy' },
  ];
}

const METHOD_OPTIONS = [
  { value: 'cash', label: METHOD_LABELS.cash, icon: Banknote },
  { value: 'card', label: METHOD_LABELS.card, icon: CreditCard },
  { value: 'bank', label: 'Bank', icon: Landmark },
  { value: 'payme', label: METHOD_LABELS.payme, icon: Smartphone },
] as const;

function isPlan(value: string | null): value is ManualSalePlan {
  return value === 'basic' || value === 'premium';
}

function isMethod(value: string | null): value is ManualSaleMethod {
  return value === 'cash' || value === 'card' || value === 'bank' || value === 'payme';
}

function isConflictCode(value: unknown): value is ManualSaleConflictCode {
  return typeof value === 'string' && value in CONFLICT_FIELDS;
}

function tooLong(max: number): string {
  return "Ko'pi bilan " + max + ' ta belgi';
}

/** Null when blank, NaN when not a whole number. Spaces are allowed: `1 399 000`. */
function whole(raw: string): number | null {
  const v = raw.replace(/[\s  ]/g, '');
  if (v === '') return null;
  return /^\d+$/.test(v) ? Number(v) : NaN;
}

function phoneError(raw: string, required: boolean): string | null {
  const v = raw.trim();
  if (!v) return required ? 'Telefon raqamini kiriting' : null;
  if (v.length > MANUAL_SALE_LIMITS.phone || normalizePhone(v) === null) return PHONE_ERROR;
  return null;
}

/** Digits with the country code, as the server stores them; the raw text if it is not a phone. */
function phoneOut(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  return normalizePhone(v) ?? v;
}

function blankToNull(raw: string): string | null {
  const v = raw.trim();
  return v === '' ? null : v;
}

/** One per opened form, and kept across retries: a second send of it is a replay, not a second sale. */
function newRequestId(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return (
    h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20)
  );
}

/** A 409 whose `detail` is the structured conflict; any other 409 carries a plain string. */
function conflictOf(err: unknown): ManualSaleConflict | null {
  if (!(err instanceof HttpErrorResponse) || err.status !== 409) return null;
  const detail: unknown = err.error?.detail;
  if (typeof detail !== 'object' || detail === null || Array.isArray(detail)) return null;
  const d = detail as Record<string, unknown>;
  if (!isConflictCode(d['code']) || typeof d['message'] !== 'string') return null;
  return detail as ManualSaleConflict;
}

/**
 * One sale, typed in by an admin: who bought, what they paid, and for which days.
 *
 * "Yangi o'quvchi" makes the account and the sale together; the answer carries the temporary
 * password, which the page shows once. "Mavjud o'quvchi" picks a pupil, fills the profile fields
 * from them, and shows what they already have, because that is what decides whether the sale is
 * refused (Pro time relabelled as Standard, a window that overlaps paid time).
 *
 * The `request_id` is made when the form opens and kept across retries. A save whose answer never
 * arrived is therefore safe to press again: the server finds the sale it already wrote and says
 * so, rather than writing a second one.
 */
@Component({
  selector: 'app-manual-sale-form',
  imports: [Button, Icon, Input, Label, PupilPickerComponent, ...DIALOG, ...RADIO_GROUP, ...TABS],
  template: `
    <app-dialog [(open)]="open" class="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
      <div appDialogHeader>
        <h2 appDialogTitle>Yangi sotuv</h2>
        <p appDialogDescription>Sotuv saqlangan zahoti o'quvchiga kirish ochiladi.</p>
      </div>

      <fieldset class="min-w-0 space-y-6" [disabled]="saving()">
        <app-tabs [value]="mode()" (valueChange)="setMode($event)">
          <div appTabsList class="grid w-full grid-cols-2">
            <button appTabsTrigger value="new">
              <svg [appIcon]="UserPlus" class="mr-2 h-4 w-4"></svg>
              Yangi o'quvchi
            </button>
            <button appTabsTrigger value="existing">
              <svg [appIcon]="UserRound" class="mr-2 h-4 w-4"></svg>
              Mavjud o'quvchi
            </button>
          </div>
        </app-tabs>

        <!-- ------------------------------------------------------------ the pupil -->
        <section class="space-y-4">
          <h3 class="text-sm font-semibold">O'quvchi</h3>

          @if (mode() === 'existing') {
            <div class="space-y-1.5">
              <label appLabel for="ms-pupil">O'quvchi</label>
              <app-pupil-picker
                [(value)]="userId"
                [(label)]="userLabel"
                inputId="ms-pupil"
                [invalid]="!!shown().pupil"
                [disabled]="saving()"
              />
              @if (shown().pupil; as msg) {
                <p class="text-xs text-destructive">{{ msg }}</p>
              }
              @switch (pupilState()) {
                @case ('loading') {
                  <p class="flex items-center gap-2 text-xs text-muted-foreground">
                    <svg [appIcon]="Loader2" class="h-3.5 w-3.5 animate-spin"></svg>
                    O'quvchi ma'lumotlari yuklanmoqda…
                  </p>
                }
                @case ('failed') {
                  <div
                    class="flex items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-300"
                  >
                    <span>O'quvchi ma'lumotlarini yuklab bo'lmadi. Sotuvni baribir saqlash mumkin.</span>
                    <button appButton type="button" variant="outline" size="sm" (click)="retryPupil()">
                      <svg [appIcon]="RefreshCw" class="mr-1.5 h-3.5 w-3.5"></svg>
                      Qayta urinish
                    </button>
                  </div>
                }
                @case ('ready') {
                  @if (pupil(); as p) {
                    <div class="space-y-0.5 rounded-md border bg-muted/40 px-3 py-2 text-sm">
                      <p class="truncate">
                        <span class="text-muted-foreground">Email:</span> {{ p.email }}
                      </p>
                      <p class="text-xs text-muted-foreground">{{ subscriptionLine() }}</p>
                    </div>
                  }
                }
              }
            </div>
          }

          <div class="space-y-1.5">
            <label appLabel for="ms-name">FIO</label>
            <input
              appInput
              id="ms-name"
              autocomplete="off"
              placeholder="Familiya Ism"
              [value]="fullName()"
              [attr.aria-invalid]="!!shown().full_name || null"
              (input)="set('full_name', text($event))"
              (blur)="touch('full_name')"
            />
            @if (shown().full_name; as msg) {
              <p class="text-xs text-destructive">{{ msg }}</p>
            }
          </div>

          <div class="grid gap-4 sm:grid-cols-2">
            <div class="space-y-1.5">
              <label appLabel for="ms-phone">
                Telefon
                @if (mode() === 'existing') {
                  <span class="font-normal text-muted-foreground">(ixtiyoriy)</span>
                }
              </label>
              <input
                appInput
                id="ms-phone"
                type="tel"
                inputmode="tel"
                autocomplete="off"
                placeholder="+998 90 123 45 67"
                [value]="phone()"
                [attr.aria-invalid]="!!shown().phone || null"
                (input)="set('phone', text($event))"
                (blur)="touch('phone')"
              />
              @if (shown().phone; as msg) {
                <p class="text-xs text-destructive">{{ msg }}</p>
              }
            </div>
            <div class="space-y-1.5">
              <label appLabel for="ms-phone-2">
                Qo'shimcha telefon <span class="font-normal text-muted-foreground">(ixtiyoriy)</span>
              </label>
              <input
                appInput
                id="ms-phone-2"
                type="tel"
                inputmode="tel"
                autocomplete="off"
                placeholder="Ota-ona raqami"
                [value]="phone2()"
                [attr.aria-invalid]="!!shown().phone_2 || null"
                (input)="set('phone_2', text($event))"
                (blur)="touch('phone_2')"
              />
              @if (shown().phone_2; as msg) {
                <p class="text-xs text-destructive">{{ msg }}</p>
              }
            </div>
          </div>

          @if (mode() === 'new') {
            <div class="space-y-1.5">
              <label appLabel for="ms-email">Email</label>
              <input
                appInput
                id="ms-email"
                type="email"
                autocomplete="off"
                placeholder="student&#64;example.com"
                [value]="email()"
                [attr.aria-invalid]="!!shown().email || null"
                (input)="set('email', text($event))"
                (blur)="touch('email')"
              />
              @if (shown().email; as msg) {
                <p class="text-xs text-destructive">{{ msg }}</p>
              } @else {
                <p class="text-xs text-muted-foreground">
                  Login shu bo'ladi. Vaqtinchalik parol saqlangandan keyin bir marta ko'rsatiladi.
                </p>
              }
            </div>
          }

          <div class="grid gap-4 sm:grid-cols-2">
            <div class="space-y-1.5">
              <label appLabel for="ms-region">
                Viloyat <span class="font-normal text-muted-foreground">(ixtiyoriy)</span>
              </label>
              <input
                appInput
                id="ms-region"
                list="ms-regions"
                autocomplete="off"
                [value]="region()"
                [attr.aria-invalid]="!!shown().region || null"
                (input)="set('region', text($event))"
                (blur)="touch('region')"
              />
              <datalist id="ms-regions">
                @for (r of regions; track r) {
                  <option [value]="r"></option>
                }
              </datalist>
              @if (shown().region; as msg) {
                <p class="text-xs text-destructive">{{ msg }}</p>
              }
            </div>
            <div class="space-y-1.5">
              <label appLabel for="ms-district">
                Tuman / Shahar <span class="font-normal text-muted-foreground">(ixtiyoriy)</span>
              </label>
              <input
                appInput
                id="ms-district"
                autocomplete="off"
                [value]="district()"
                [attr.aria-invalid]="!!shown().district || null"
                (input)="set('district', text($event))"
                (blur)="touch('district')"
              />
              @if (shown().district; as msg) {
                <p class="text-xs text-destructive">{{ msg }}</p>
              }
            </div>
          </div>

          <div class="space-y-1.5">
            <label appLabel for="ms-school">
              Maktab / O'quv markazi <span class="font-normal text-muted-foreground">(ixtiyoriy)</span>
            </label>
            <input
              appInput
              id="ms-school"
              autocomplete="off"
              [value]="school()"
              [attr.aria-invalid]="!!shown().school || null"
              (input)="set('school', text($event))"
              (blur)="touch('school')"
            />
            @if (shown().school; as msg) {
              <p class="text-xs text-destructive">{{ msg }}</p>
            }
          </div>
        </section>

        <!-- ------------------------------------------------------------ the payment -->
        <section class="space-y-4 border-t pt-5">
          <h3 class="text-sm font-semibold">To'lov</h3>

          <div class="space-y-1.5">
            <p id="ms-plan-label" class="text-sm font-medium leading-none">Tarif</p>
            <app-radio-group
              aria-labelledby="ms-plan-label"
              class="grid-cols-1 sm:grid-cols-2"
              [value]="plan()"
              [disabled]="saving()"
              (valueChange)="setPlan($event)"
            >
              @for (p of planOptions(); track p.value) {
                <label
                  class="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm"
                  [class.border-primary]="plan() === p.value"
                >
                  <button appRadioItem [value]="p.value"></button>
                  <span class="flex-1 font-medium">{{ p.label }}</span>
                  <span class="text-xs tabular-nums text-muted-foreground">{{ p.price }}</span>
                </label>
              }
            </app-radio-group>
            @if (shown().plan; as msg) {
              <p class="text-xs text-destructive">{{ msg }}</p>
            }
          </div>

          <div class="grid gap-4 sm:grid-cols-2">
            <div class="space-y-1.5">
              <label appLabel for="ms-amount">Summa</label>
              <div class="relative">
                <input
                  appInput
                  id="ms-amount"
                  inputmode="numeric"
                  autocomplete="off"
                  class="pr-14 tabular-nums"
                  placeholder="359000"
                  [value]="amountRaw()"
                  [attr.aria-invalid]="!!shown().amount || null"
                  (input)="set('amount', text($event))"
                  (blur)="touch('amount')"
                />
                <span
                  class="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground"
                  >so'm</span
                >
              </div>
              @if (shown().amount; as msg) {
                <p class="text-xs text-destructive">{{ msg }}</p>
              } @else {
                <p class="text-xs text-muted-foreground">{{ amountHint() }}</p>
              }
            </div>
            <div class="space-y-1.5">
              <label appLabel for="ms-receipt">
                Chek / tranzaksiya raqami
                <span class="font-normal text-muted-foreground">(ixtiyoriy)</span>
              </label>
              <input
                appInput
                id="ms-receipt"
                autocomplete="off"
                [value]="receipt()"
                [attr.aria-invalid]="!!shown().receipt || null"
                (input)="set('receipt', text($event))"
                (blur)="touch('receipt')"
              />
              @if (shown().receipt; as msg) {
                <p class="text-xs text-destructive">{{ msg }}</p>
              }
            </div>
          </div>

          <div class="space-y-1.5">
            <p id="ms-method-label" class="text-sm font-medium leading-none">To'lov usuli</p>
            <app-radio-group
              aria-labelledby="ms-method-label"
              class="grid-cols-2 sm:grid-cols-4"
              [value]="method()"
              [disabled]="saving()"
              (valueChange)="setMethod($event)"
            >
              @for (m of methodOptions; track m.value) {
                <label
                  class="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm"
                  [class.border-primary]="method() === m.value"
                >
                  <button appRadioItem [value]="m.value"></button>
                  <svg [appIcon]="m.icon" class="h-4 w-4 text-muted-foreground"></svg>
                  {{ m.label }}
                </label>
              }
            </app-radio-group>
            @if (shown().method; as msg) {
              <p class="text-xs text-destructive">{{ msg }}</p>
            }
          </div>

          <div class="space-y-1.5">
            <label appLabel for="ms-promo">
              Promo kod <span class="font-normal text-muted-foreground">(ixtiyoriy)</span>
            </label>
            <input
              appInput
              id="ms-promo"
              autocomplete="off"
              class="font-mono uppercase"
              [value]="promo()"
              [attr.aria-invalid]="!!shown().promo || null"
              (input)="set('promo', text($event))"
              (blur)="touch('promo')"
            />
            @if (shown().promo; as msg) {
              <p class="text-xs text-destructive">{{ msg }}</p>
            } @else {
              <p class="text-xs text-muted-foreground">
                Faqat yozib qo'yiladi — kod ishlatilgan deb hisoblanmaydi.
              </p>
            }
          </div>
        </section>

        <!-- ------------------------------------------------------------ the window -->
        <section class="space-y-4 border-t pt-5">
          <h3 class="text-sm font-semibold">Muddat</h3>

          <div class="grid gap-4 sm:grid-cols-2">
            <div class="space-y-1.5">
              <label appLabel for="ms-start">Boshlanish</label>
              <input
                appInput
                id="ms-start"
                type="date"
                [value]="startDate()"
                [attr.aria-invalid]="!!shown().start || null"
                (input)="set('start', text($event))"
                (blur)="touch('start')"
              />
              @if (shown().start; as msg) {
                <p class="text-xs text-destructive">{{ msg }}</p>
              }
            </div>
            <div class="space-y-1.5">
              <label appLabel for="ms-end">Tugash</label>
              <input
                appInput
                id="ms-end"
                type="date"
                [min]="startDate()"
                [value]="endDate()"
                [attr.aria-invalid]="!!shown().end || null"
                (input)="set('end', text($event))"
                (blur)="touch('end')"
              />
              @if (shown().end; as msg) {
                <p class="text-xs text-destructive">{{ msg }}</p>
              } @else if (windowDays(); as days) {
                <p class="text-xs text-muted-foreground">Muddat: {{ days }} kun</p>
              }
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            @for (n of monthPresets; track n) {
              <button
                appButton
                type="button"
                size="sm"
                [variant]="activePreset() === n ? 'secondary' : 'outline'"
                [disabled]="!startValid()"
                (click)="applyMonths(n)"
              >
                +{{ n }} oy
              </button>
            }
          </div>

          <p class="flex items-start gap-2 text-xs text-muted-foreground">
            <svg [appIcon]="Info" class="mt-0.5 h-3.5 w-3.5 shrink-0"></svg>
            <span>Kirish sotuv saqlangan zahoti ochiladi — boshlanish sanasi kelajakda bo'lsa ham.</span>
          </p>
        </section>
      </fieldset>

      @if (conflict(); as c) {
        <div
          role="alert"
          class="space-y-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-300"
        >
          <div class="flex gap-2">
            <svg [appIcon]="TriangleAlert" class="mt-0.5 h-4 w-4 shrink-0"></svg>
            <p>{{ c.message }}</p>
          </div>
          @if (switchTarget() !== null || overlapStart()) {
            <div class="flex flex-wrap gap-2 pl-6">
              @if (switchTarget(); as id) {
                <button appButton type="button" variant="outline" size="sm" (click)="switchToExisting(id)">
                  <svg [appIcon]="UserRound" class="mr-1.5 h-3.5 w-3.5"></svg>
                  Mavjud o'quvchiga o'tish
                </button>
              }
              @if (overlapStart(); as start) {
                <button appButton type="button" variant="outline" size="sm" (click)="startAfterCurrent(start)">
                  Joriy obuna tugagach boshlash ({{ shortDate(start) }})
                </button>
              }
            </div>
          }
        </div>
      }

      @if (serverError(); as msg) {
        <div
          role="alert"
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
        <button appButton type="button" variant="outline" appDialogClose>Bekor qilish</button>
        <button appButton type="button" [disabled]="!canSave()" (click)="save()">
          @if (saving()) {
            <svg [appIcon]="Loader2" class="mr-2 h-4 w-4 animate-spin"></svg>
          }
          Saqlash
        </button>
      </div>
    </app-dialog>
  `,
})
export class ManualSaleFormComponent {
  private readonly sales = inject(ManualSalesService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly open = model(false);
  /** Every sale the server wrote or found, even one answered after the form was closed. */
  readonly saved = output<ManualSaleCreateResult>();

  protected readonly Info = Info;
  protected readonly Loader2 = Loader2;
  protected readonly RefreshCw = RefreshCw;
  protected readonly TriangleAlert = TriangleAlert;
  protected readonly UserPlus = UserPlus;
  protected readonly UserRound = UserRound;

  protected readonly planOptions = computed(planOptions);
  protected readonly methodOptions = METHOD_OPTIONS;
  protected readonly monthPresets = MONTH_PRESETS;
  protected readonly regions = UZ_REGIONS;

  // ------------------------------------------------------------------ state

  protected readonly mode = signal<Mode>('new');
  protected readonly userId = signal<number | null>(null);
  protected readonly userLabel = signal<string | null>(null);
  protected readonly pupil = signal<PupilProfile | null>(null);
  protected readonly pupilState = signal<PupilState>('idle');

  protected readonly fullName = signal('');
  protected readonly phone = signal('');
  protected readonly phone2 = signal('');
  protected readonly email = signal('');
  protected readonly region = signal('');
  protected readonly district = signal('');
  protected readonly school = signal('');

  protected readonly plan = signal<ManualSalePlan | null>(null);
  protected readonly amountRaw = signal('');
  protected readonly method = signal<ManualSaleMethod | null>(null);
  protected readonly receipt = signal('');
  protected readonly promo = signal('');

  protected readonly startDate = signal(todayTashkentDate());
  protected readonly endDate = signal('');

  protected readonly saving = signal(false);
  protected readonly serverError = signal<string | null>(null);
  protected readonly conflict = signal<ManualSaleConflict | null>(null);
  /** A 422's per-field messages; each stands until its field is edited. */
  private readonly serverFieldErrors = signal<FormErrors>({});
  private readonly touched = signal<ReadonlySet<FieldKey>>(new Set());

  private requestId = newRequestId();
  /** Bumped by `reset()`, so an answer to an earlier form is not written into this one. */
  private generation = 0;
  /** Bumped per pupil load, so a slow answer for the previous pick is dropped. */
  private pupilGeneration = 0;
  /** What the picked pupil put in each field — cleared again if the pick is undone. */
  private readonly prefilled = new Map<PrefillKey, string>();

  // ------------------------------------------------------------------ derived

  /** A pupil the server would refuse, said before the admin types the rest. */
  private readonly pupilBlock = computed(() => {
    const p = this.pupil();
    if (!p) return null;
    if (p.role !== 'student') return "Faqat o'quvchiga sotish mumkin";
    if (!p.is_active) return "O'quvchining akkaunti faol emas";
    return null;
  });

  protected readonly subscriptionLine = computed(() => {
    const s = this.pupil()?.subscription;
    if (!s || s.plan === 'free' || s.status !== 'active' || isPast(s.expires_at)) {
      return "Faol obuna yo'q";
    }
    const label = s.plan === 'premium' ? PLAN_LABELS.premium : PLAN_LABELS.basic;
    if (!s.expires_at) return 'Joriy obuna: ' + label + ', cheksiz';
    return 'Joriy obuna: ' + label + ', ' + formatTashkent(s.expires_at, { time: false }) + ' gacha';
  });

  protected readonly startValid = computed(() => DATE_RE.test(this.startDate()));

  /** Inclusive: a sale from the 1st to the 30th is 30 days. */
  protected readonly windowDays = computed(() => {
    const diff = daysBetweenDates(this.startDate(), this.endDate());
    return diff === null || diff < 0 ? null : diff + 1;
  });

  protected readonly activePreset = computed(() => {
    const start = this.startDate();
    const end = this.endDate();
    if (!DATE_RE.test(start) || !end) return null;
    return MONTH_PRESETS.find((n) => addDaysDate(addMonthsDate(start, n), -1) === end) ?? null;
  });

  protected readonly amountHint = computed(() => {
    const n = whole(this.amountRaw());
    if (n !== null && !Number.isNaN(n) && n > 0) return formatSom(n);
    return 'Oylik narx tarif yonida. Bir necha oyga sotilsa, jami summani kiriting.';
  });

  protected readonly errors = computed<FormErrors>(() => {
    const e: FormErrors = {};
    const L = MANUAL_SALE_LIMITS;
    const isNew = this.mode() === 'new';

    if (!isNew) {
      const block = this.pupilBlock();
      if (this.userId() === null) e.pupil = "O'quvchini tanlang";
      else if (this.pupilState() === 'missing') e.pupil = "O'quvchi topilmadi";
      else if (block) e.pupil = block;
    }

    const name = this.fullName().trim();
    if (!name) e.full_name = 'FIO kiriting';
    else if (name.length > L.fullName) e.full_name = tooLong(L.fullName);

    const phone = phoneError(this.phone(), isNew);
    if (phone) e.phone = phone;
    const phone2 = phoneError(this.phone2(), false);
    if (phone2) e.phone_2 = phone2;

    if (isNew) {
      const email = this.email().trim();
      if (!email) e.email = 'Emailni kiriting';
      else if (email.length > L.email) e.email = tooLong(L.email);
      else if (!EMAIL_RE.test(email)) e.email = "Email noto'g'ri";
    }

    if (this.region().trim().length > L.region) e.region = tooLong(L.region);
    if (this.district().trim().length > L.district) e.district = tooLong(L.district);
    if (this.school().trim().length > L.school) e.school = tooLong(L.school);

    if (this.plan() === null) e.plan = 'Tarifni tanlang';
    if (this.method() === null) e.method = "To'lov usulini tanlang";

    const amount = whole(this.amountRaw());
    if (amount === null) e.amount = 'Summani kiriting';
    else if (Number.isNaN(amount)) e.amount = "Summa butun son bo'lishi kerak";
    else if (amount < 1) e.amount = "Summa 0 dan katta bo'lishi kerak";
    else if (amount > L.amountMax) e.amount = formatSom(L.amountMax) + 'dan oshmasin';

    if (this.receipt().trim().length > L.receipt) e.receipt = tooLong(L.receipt);
    if (this.promo().trim().length > L.promo) e.promo = tooLong(L.promo);

    const start = this.startDate();
    const end = this.endDate();
    if (!start) e.start = 'Boshlanish sanasini kiriting';
    else if (!DATE_RE.test(start)) e.start = "Sana noto'g'ri";
    if (!end) e.end = 'Tugash sanasini kiriting';
    else if (!DATE_RE.test(end)) e.end = "Sana noto'g'ri";
    else if (!e.start) {
      const diff = daysBetweenDates(start, end);
      if (diff === null) e.end = "Sana noto'g'ri";
      else if (diff < 0) e.end = "Tugash sanasi boshlanish sanasidan oldin bo'lishi mumkin emas";
      else if (diff > L.maxDays) e.end = "Bir sotuv ko'pi bilan " + L.maxDays + ' kunga ochiladi';
    }
    return e;
  });

  /** Fields still empty: their "required" waits until they have been visited. */
  private readonly blankFields = computed(() => {
    const out = new Set<FieldKey>();
    const isNew = this.mode() === 'new';
    if (!isNew && this.userId() === null) out.add('pupil');
    if (!this.fullName().trim()) out.add('full_name');
    if (isNew && !this.phone().trim()) out.add('phone');
    if (isNew && !this.email().trim()) out.add('email');
    if (this.plan() === null) out.add('plan');
    if (this.method() === null) out.add('method');
    if (!this.amountRaw().trim()) out.add('amount');
    if (!this.startDate()) out.add('start');
    if (!this.endDate()) out.add('end');
    return out;
  });

  protected readonly shown = computed<FormErrors>(() => {
    const all = this.errors();
    const blank = this.blankFields();
    const touched = this.touched();
    const out: FormErrors = { ...this.serverFieldErrors() };
    for (const key of Object.keys(all) as FieldKey[]) {
      if (!blank.has(key) || touched.has(key)) out[key] = all[key];
    }
    return out;
  });

  /** The first thing still missing, said beside the button it is disabling. */
  protected readonly pendingHint = computed(() => {
    if (this.saving() || this.conflict()) return null;
    if (this.mode() === 'existing' && this.pupilState() === 'loading') {
      return "O'quvchi ma'lumotlari yuklanmoqda…";
    }
    const all = this.errors();
    const shown = this.shown();
    const waiting = (Object.keys(all) as FieldKey[]).find((k) => !shown[k]);
    return waiting ? (all[waiting] ?? null) : null;
  });

  protected readonly canSave = computed(
    () =>
      !this.saving() &&
      !this.conflict() &&
      Object.keys(this.errors()).length === 0 &&
      !(this.mode() === 'existing' && this.pupilState() === 'loading'),
  );

  /** "Mavjud o'quvchiga o'tish": the account the email or phone already belongs to. */
  protected readonly switchTarget = computed(() => {
    const c = this.conflict();
    if (!c || (c.code !== 'EMAIL_TAKEN' && c.code !== 'PHONE_TAKEN')) return null;
    const id = c.existing_user_id;
    if (id === undefined || (this.mode() === 'existing' && id === this.userId())) return null;
    return id;
  });

  protected readonly overlapStart = computed(() => {
    const c = this.conflict();
    return c?.code === 'OVERLAP' && c.suggested_start ? c.suggested_start : null;
  });

  constructor() {
    inject(PaymentService).loadPrices();
    effect(() => {
      const open = this.open();
      untracked(() => {
        if (open) this.reset();
      });
    });
    // Picking, replacing or clearing the pupil reloads their profile into the form.
    effect(() => {
      const id = this.userId();
      untracked(() => {
        this.edited('pupil');
        this.loadPupil(id);
      });
    });
  }

  // ------------------------------------------------------------------ template handlers

  protected text(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected touch(key: FieldKey): void {
    if (this.touched().has(key)) return;
    this.touched.update((set) => new Set(set).add(key));
  }

  protected set(key: TextKey, value: string): void {
    this.textField(key).set(value);
    this.edited(key);
  }

  protected setMode(value: string): void {
    if ((value !== 'new' && value !== 'existing') || value === this.mode()) return;
    this.mode.set(value);
    this.conflict.set(null);
    this.serverError.set(null);
    this.serverFieldErrors.set({});
    // A new pupil must not inherit the picked one's name and phone.
    if (value === 'new') this.userId.set(null);
  }

  /** Picking a tier fills in its monthly price, unless the admin has typed a different sum. */
  protected setPlan(value: string | null): void {
    if (!isPlan(value)) return;
    this.plan.set(value);
    this.edited('plan');
    const amount = this.amountRaw().trim();
    const listPrices = Object.values(TIER_PRICES).map(String);
    if (amount === '' || listPrices.includes(amount)) {
      this.amountRaw.set(String(TIER_PRICES[value]));
      this.edited('amount');
    }
  }

  protected setMethod(value: string | null): void {
    if (!isMethod(value)) return;
    this.method.set(value);
    this.edited('method');
  }

  /** `+3 oy` from the 1st of March ends on the 31st of May: the last day is inclusive. */
  protected applyMonths(months: number): void {
    const start = this.startDate();
    if (!DATE_RE.test(start)) return;
    const end = addDaysDate(addMonthsDate(start, months), -1);
    if (!end) return;
    this.endDate.set(end);
    this.touch('end');
    this.edited('end');
  }

  protected retryPupil(): void {
    this.loadPupil(this.userId());
  }

  /** From a 409 EMAIL_TAKEN / PHONE_TAKEN: sell to that account instead, keeping the sale fields. */
  protected switchToExisting(id: number): void {
    this.conflict.set(null);
    this.serverError.set(null);
    this.serverFieldErrors.set({});
    this.mode.set('existing');
    this.userLabel.set(null);
    this.userId.set(id);
  }

  /** From a 409 OVERLAP: start the day after the current time runs out, keeping the length. */
  protected startAfterCurrent(start: string): void {
    const diff = daysBetweenDates(this.startDate(), this.endDate());
    this.startDate.set(start);
    if (diff !== null && diff >= 0) this.endDate.set(addDaysDate(start, diff));
    this.touch('start');
    this.touch('end');
    this.edited('start');
    this.edited('end');
  }

  protected shortDate(date: string): string {
    return formatTashkent(date + 'T00:00:00+05:00', { time: false });
  }

  // ------------------------------------------------------------------ saving

  protected save(): void {
    const plan = this.plan();
    const method = this.method();
    if (!this.canSave() || !plan || !method) return;
    const generation = this.generation;
    this.saving.set(true);
    this.serverError.set(null);
    this.sales
      .create(this.body(plan, method))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          // The sale exists either way, so the page hears of it — and shows the password —
          // even if the form was closed while it was saving.
          this.saved.emit(result);
          if (generation !== this.generation) return;
          this.saving.set(false);
          this.open.set(false);
        },
        error: (err: unknown) => {
          const stale = generation !== this.generation;
          if (stale || !this.open()) {
            this.toast.toast({
              title: "Sotuvni saqlab bo'lmadi",
              description: this.closedMessage(err),
              variant: 'destructive',
            });
          }
          if (stale) return;
          this.saving.set(false);
          this.showError(err);
        },
      });
  }

  private body(plan: ManualSalePlan, method: ManualSaleMethod): ManualSaleCreateBody {
    const isNew = this.mode() === 'new';
    return {
      request_id: this.requestId,
      is_new_user: isNew,
      user_id: isNew ? null : this.userId(),
      full_name: this.fullName().trim(),
      phone: phoneOut(this.phone()),
      phone_2: phoneOut(this.phone2()),
      email: isNew ? this.email().trim() : null,
      region: blankToNull(this.region()),
      district: blankToNull(this.district()),
      school_or_center: blankToNull(this.school()),
      plan,
      amount_uzs: whole(this.amountRaw()) ?? 0,
      payment_method: method,
      receipt_or_transaction_id: blankToNull(this.receipt()),
      promo_code: blankToNull(this.promo()),
      start_date: this.startDate(),
      end_date: this.endDate(),
    };
  }

  private showError(err: unknown): void {
    const conflict = conflictOf(err);
    if (conflict) {
      this.conflict.set(conflict);
      return;
    }
    if (err instanceof HttpErrorResponse && err.status === 422) {
      this.serverError.set(this.applyValidation(err.error?.detail));
      return;
    }
    if (err instanceof HttpErrorResponse && (err.status === 0 || err.status >= 500)) {
      this.serverError.set(NO_ANSWER);
      return;
    }
    this.serverError.set(apiErrorMessage(err, "Sotuvni saqlab bo'lmadi"));
  }

  /** The toast for a failure nobody is looking at the form for. */
  private closedMessage(err: unknown): string {
    const conflict = conflictOf(err);
    if (conflict) return conflict.message;
    if (err instanceof HttpErrorResponse && (err.status === 0 || err.status >= 500)) {
      return NO_ANSWER_CLOSED;
    }
    return apiErrorMessage(err, "Sotuvni saqlab bo'lmadi");
  }

  /**
   * A 422's messages go under their fields; what has no field on screen goes in the box above the
   * buttons. The box is never empty-handed: with every message placed, it points at them.
   */
  private applyValidation(detail: unknown): string | null {
    if (!Array.isArray(detail)) return apiErrorMessage(null, "Ma'lumotlar noto'g'ri");
    const fields: FormErrors = {};
    const rest: string[] = [];
    for (const item of detail) {
      const msg: unknown = item?.msg;
      if (typeof msg !== 'string' || !msg) continue;
      const text = msg === 'Field required' ? "To'ldirilishi shart" : msg;
      const loc: unknown[] = Array.isArray(item.loc) ? item.loc : [];
      const name = [...loc].reverse().find((p): p is string => typeof p === 'string');
      const key = name === undefined ? undefined : SERVER_FIELDS[name];
      if (key && this.isOnScreen(key)) {
        fields[key] ??= text;
        this.touch(key);
      } else {
        rest.push(text);
      }
    }
    this.serverFieldErrors.set(fields);
    if (rest.length) return rest.join(', ');
    return Object.keys(fields).length ? 'Belgilangan maydonlarni tuzating.' : "Ma'lumotlar noto'g'ri";
  }

  private isOnScreen(key: FieldKey): boolean {
    if (key === 'email') return this.mode() === 'new';
    if (key === 'pupil') return this.mode() === 'existing';
    return true;
  }

  // ------------------------------------------------------------------ state changes

  /** An edit settles the server's complaint about that field, and any 409 it could have fixed. */
  private edited(key: FieldKey): void {
    const serverErrors = this.serverFieldErrors();
    if (serverErrors[key]) {
      const next = { ...serverErrors };
      delete next[key];
      this.serverFieldErrors.set(next);
    }
    const c = this.conflict();
    if (c && CONFLICT_FIELDS[c.code].includes(key)) this.conflict.set(null);
  }

  private textField(key: TextKey): WritableSignal<string> {
    switch (key) {
      case 'full_name':
        return this.fullName;
      case 'phone':
        return this.phone;
      case 'phone_2':
        return this.phone2;
      case 'email':
        return this.email;
      case 'region':
        return this.region;
      case 'district':
        return this.district;
      case 'school':
        return this.school;
      case 'amount':
        return this.amountRaw;
      case 'receipt':
        return this.receipt;
      case 'promo':
        return this.promo;
      case 'start':
        return this.startDate;
      case 'end':
        return this.endDate;
    }
  }

  private loadPupil(id: number | null): void {
    const generation = ++this.pupilGeneration;
    this.pupil.set(null);
    // The previous pupil's details leave with them; whatever the admin typed stays.
    this.clearPrefills();
    if (id === null) {
      this.pupilState.set('idle');
      return;
    }
    this.pupilState.set('loading');
    this.sales
      .getPupil(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (p) => {
          if (generation !== this.pupilGeneration) return;
          this.pupil.set(p);
          this.pupilState.set('ready');
          this.applyPupil(p);
        },
        error: (err: unknown) => {
          if (generation !== this.pupilGeneration) return;
          const missing = err instanceof HttpErrorResponse && err.status === 404;
          this.pupilState.set(missing ? 'missing' : 'failed');
        },
      });
  }

  /** Fills the empty fields from the profile. A field the admin has typed in is left alone. */
  private applyPupil(p: PupilProfile): void {
    const phone = p.phone ? normalizePhone(p.phone) : null;
    const values: Record<PrefillKey, string> = {
      full_name: p.full_name?.trim() ?? '',
      phone: phone ? formatPhone(phone) : '',
      region: p.region?.trim() ?? '',
      district: p.district?.trim() ?? '',
      school: p.school_or_center?.trim() ?? '',
    };
    for (const key of PREFILL_KEYS) {
      const field = this.textField(key);
      const value = values[key];
      if (!value || field().trim() !== '') continue;
      field.set(value);
      this.prefilled.set(key, value);
    }
    if (this.userLabel() === null) this.userLabel.set(p.full_name || p.email);
  }

  private clearPrefills(): void {
    for (const [key, value] of this.prefilled) {
      const field = this.textField(key);
      if (field() === value) field.set('');
    }
    this.prefilled.clear();
  }

  private reset(): void {
    this.generation++;
    this.pupilGeneration++;
    this.requestId = newRequestId();
    this.prefilled.clear();

    this.mode.set('new');
    this.userId.set(null);
    this.userLabel.set(null);
    this.pupil.set(null);
    this.pupilState.set('idle');

    this.fullName.set('');
    this.phone.set('');
    this.phone2.set('');
    this.email.set('');
    this.region.set('');
    this.district.set('');
    this.school.set('');

    this.plan.set(null);
    this.amountRaw.set('');
    this.method.set(null);
    this.receipt.set('');
    this.promo.set('');

    this.startDate.set(todayTashkentDate());
    this.endDate.set('');

    this.saving.set(false);
    this.serverError.set(null);
    this.conflict.set(null);
    this.serverFieldErrors.set({});
    this.touched.set(new Set());
  }
}

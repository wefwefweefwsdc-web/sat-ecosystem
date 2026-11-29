import { Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Copy, KeyRound, Loader2, RefreshCw, TriangleAlert } from 'lucide';
import { ALERT_DIALOG, Button, Icon } from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { formatTashkent } from '@lib/tashkent-time';
import { ManualSalesService, formatSom } from './manual-sales.service';
import type { ManualSaleCreateResult, ManualSaleCredentials } from './manual-sales.types';

/**
 * The one moment a new pupil's temporary password is visible: the answer to the sale that made
 * their account. Nothing stores it — not the server, not this page — so the dialog closes only on
 * "Saqladim". The backdrop does not close an alert dialog, and Escape is switched off here.
 *
 * A replayed sale (the same `request_id` sent twice: a double click, a retry after a dropped
 * answer) carries no password, because the first answer already did. If that first answer never
 * arrived and the sale made the account, "Parolni qayta yaratish" asks for a new one; the server
 * allows that only until the pupil first signs in.
 *
 * The parent passes the result in and drops it on `closed`, so the password leaves every signal
 * the moment the admin is done with it.
 */
@Component({
  selector: 'app-manual-sale-credentials',
  imports: [Button, Icon, ...ALERT_DIALOG],
  template: `
    <app-alert-dialog [open]="!!result()" [closeOnEscape]="false" class="sm:max-w-md">
      @if (result(); as r) {
        <div appAlertDialogHeader>
          <h2 appAlertDialogTitle>{{ title() }}</h2>
          <p appAlertDialogDescription>{{ description() }}</p>
        </div>

        @if (queuedNote(); as note) {
          <p class="text-xs font-medium text-muted-foreground" aria-live="polite">{{ note }}</p>
        }

        <div class="rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <p class="font-medium">
            <span class="font-mono text-xs text-muted-foreground">{{ r.sale.label }}</span>
            {{ r.sale.full_name || '—' }}
          </p>
          <p class="text-xs text-muted-foreground">{{ saleLine() }}</p>
        </div>

        @if (credentials(); as c) {
          <dl class="space-y-3">
            <div class="space-y-1">
              <dt class="text-xs font-medium uppercase tracking-wide text-muted-foreground">Login</dt>
              <dd class="flex items-center gap-2">
                <code class="min-w-0 flex-1 truncate rounded-md border bg-background px-3 py-2 font-mono text-sm">{{
                  c.email
                }}</code>
                <button
                  appButton
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="Loginni nusxalash"
                  (click)="copy(c.email, 'Login')"
                >
                  <svg [appIcon]="Copy" class="h-4 w-4"></svg>
                </button>
              </dd>
            </div>
            <div class="space-y-1">
              <dt class="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Vaqtinchalik parol
              </dt>
              <dd class="flex items-center gap-2">
                <code
                  class="min-w-0 flex-1 truncate rounded-md border bg-background px-3 py-2 font-mono text-base tracking-wider"
                  >{{ c.temporary_password }}</code
                >
                <button
                  appButton
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="Parolni nusxalash"
                  (click)="copy(c.temporary_password, 'Parol')"
                >
                  <svg [appIcon]="Copy" class="h-4 w-4"></svg>
                </button>
              </dd>
            </div>
          </dl>

          <button appButton type="button" variant="secondary" class="w-full" (click)="copyBoth(c)">
            <svg [appIcon]="Copy" class="mr-2 h-4 w-4"></svg>
            Hammasini nusxalash
          </button>

          <p
            class="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200"
          >
            <svg [appIcon]="TriangleAlert" class="mt-0.5 h-4 w-4 shrink-0"></svg>
            <span>
              Bu parol boshqa ko'rsatilmaydi. Oynani yopishdan oldin nusxalab oling va o'quvchiga
              bering.
            </span>
          </p>
        } @else if (canReset()) {
          <p class="flex items-start gap-2 text-sm text-muted-foreground">
            <svg [appIcon]="KeyRound" class="mt-0.5 h-4 w-4 shrink-0"></svg>
            <span>
              Parol birinchi javobda ko'rsatilgan edi. U yo'qolgan bo'lsa, o'quvchi hali tizimga
              kirmagan ekan, yangisini yaratish mumkin — eskisi ishlamay qoladi.
            </span>
          </p>
        }

        @if (resetError(); as message) {
          <p
            role="alert"
            class="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          >
            <svg [appIcon]="TriangleAlert" class="mt-0.5 h-4 w-4 shrink-0"></svg>
            <span>{{ message }}</span>
          </p>
        }

        <div appAlertDialogFooter>
          @if (canReset() && !credentials()) {
            <button
              appButton
              type="button"
              variant="outline"
              class="mt-2 sm:mt-0"
              [disabled]="resetting()"
              (click)="reset(r.sale.id)"
            >
              @if (resetting()) {
                <svg [appIcon]="Loader2" class="mr-2 h-4 w-4 animate-spin"></svg>
              } @else {
                <svg [appIcon]="RefreshCw" class="mr-2 h-4 w-4"></svg>
              }
              Parolni qayta yaratish
            </button>
          }
          <!--
            aria-disabled, not disabled, while settling: a disabled button drops the focus it holds
            to the body, and from there Tab walks out of the dialog's focus trap.
          -->
          <button
            appAlertDialogAction
            type="button"
            [disabled]="resetting()"
            [attr.aria-disabled]="settling() || null"
            [class.opacity-50]="settling()"
            (click)="done()"
          >
            {{ credentials() ? 'Saqladim' : 'Yopish' }}
          </button>
        </div>
      }
    </app-alert-dialog>
  `,
})
export class ManualSaleCredentialsComponent {
  private readonly sales = inject(ManualSalesService);
  private readonly destroyRef = inject(DestroyRef);

  /** The sale's answer; the dialog is open while it is set. */
  readonly result = input<ManualSaleCreateResult | null>(null);
  /** How many more sales wait behind this one, each with its own password to show. */
  readonly queued = input(0);
  /** "Saqladim" or "Yopish": the parent drops the result, and the password with it. */
  readonly closed = output<void>();

  protected readonly Copy = Copy;
  protected readonly KeyRound = KeyRound;
  protected readonly Loader2 = Loader2;
  protected readonly RefreshCw = RefreshCw;
  protected readonly TriangleAlert = TriangleAlert;

  /** A password made here by "Parolni qayta yaratish", for a replayed sale. */
  private readonly regenerated = signal<ManualSaleCredentials | null>(null);
  protected readonly resetting = signal(false);
  protected readonly resetError = signal<string | null>(null);
  /** Bumped for every new result, so a reset answering after the dialog moved on is dropped. */
  private generation = 0;
  /**
   * Set for a second after one queued sale gives way to the next. The dialog stays up between
   * them (taking it down would let a second click land on the page behind), so the same button
   * sits under the pointer: without this, a double click on "Saqladim" would dismiss the next
   * pupil's password before anyone read it.
   */
  protected readonly settling = signal(false);
  private shown: ManualSaleCreateResult | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly credentials = computed(
    () => this.result()?.credentials ?? this.regenerated() ?? null,
  );
  protected readonly queuedNote = computed(() => {
    const n = this.queued();
    return n > 0 ? 'Navbatda yana ' + n + ' ta sotuv bor' : null;
  });
  protected readonly canReset = computed(() => {
    const r = this.result();
    return !!r && r.replayed && r.sale.created_account && !r.sale.personal_data_removed;
  });

  protected readonly title = computed(() => {
    const r = this.result();
    if (!r) return '';
    if (!r.replayed) return "O'quvchi akkaunti yaratildi";
    return this.regenerated() ? 'Yangi parol yaratildi' : 'Sotuv avval saqlangan';
  });
  protected readonly description = computed(() => {
    const r = this.result();
    if (!r) return '';
    if (!r.replayed) {
      return "Sotuv saqlandi va kirish ochildi. Login va vaqtinchalik parolni o'quvchiga bering.";
    }
    if (this.regenerated()) return "Eski parol endi ishlamaydi. Yangisini o'quvchiga bering.";
    return 'Bu sotuv allaqachon yozilgan edi, shuning uchun ikkinchi marta yozilmadi.';
  });
  protected readonly saleLine = computed(() => {
    const sale = this.result()?.sale;
    if (!sale) return '';
    return [
      sale.plan_name ?? '—',
      formatSom(sale.amount_uzs),
      formatTashkent(sale.starts_on, { time: false }) +
        ' – ' +
        formatTashkent(sale.ends_on, { time: false }),
    ].join(' · ');
  });

  constructor() {
    // A new result (or none) starts clean: no password from an earlier dialog survives into it.
    effect(() => {
      const next = this.result();
      untracked(() => {
        this.generation++;
        this.regenerated.set(null);
        this.resetError.set(null);
        this.resetting.set(false);
        const swapped = this.shown !== null && next !== null && next !== this.shown;
        this.shown = next;
        clearTimeout(this.settleTimer);
        this.settling.set(swapped);
        if (swapped) this.settleTimer = setTimeout(() => this.settling.set(false), 1000);
      });
    });
    this.destroyRef.onDestroy(() => {
      clearTimeout(this.settleTimer);
      this.regenerated.set(null);
    });
  }

  protected copy(text: string, what: string): void {
    this.sales.copy(text, what);
  }

  protected copyBoth(c: ManualSaleCredentials): void {
    this.sales.copy('Login: ' + c.email + '\nParol: ' + c.temporary_password, 'Login va parol');
  }

  protected reset(saleId: number): void {
    if (this.resetting()) return;
    const generation = this.generation;
    this.resetting.set(true);
    this.resetError.set(null);
    this.sales
      .resetPassword(saleId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (creds) => {
          if (generation !== this.generation) return;
          this.resetting.set(false);
          this.regenerated.set(creds);
        },
        error: (err: unknown) => {
          if (generation !== this.generation) return;
          this.resetting.set(false);
          this.resetError.set(apiErrorMessage(err, "Parolni yaratib bo'lmadi. Qayta urinib ko'ring."));
        },
      });
  }

  protected done(): void {
    if (this.settling()) return;
    this.regenerated.set(null);
    this.closed.emit();
  }
}

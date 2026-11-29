import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LoaderCircle } from 'lucide';
import { AuthService, AuthStore, TOKEN_KEY } from '@core/auth';
import { apiErrorMessage } from '@core/api/api-error';
import { metaEvent } from '@core/telemetry/meta-pixel';
import {
  GuestCheckoutService,
  TIER_LABELS,
  readGuestClaim,
  writeGuestClaim,
  type GuestOrderStatus,
} from '@core/payments';
import { Icon, ToastService } from '@ui';
import { EntryTrialOffer } from '@core/payments/entry-trial-offer';
import { buyingPlan, safeNext } from './next-url';
import { PasswordChecklist, passwordMeetsRules } from './password-checklist';

type Field = 'full_name' | 'phone' | 'parent_phone' | 'email' | 'password' | 'confirmPassword';

/** zod's `.refine(p => p.password === p.confirmPassword, { path: ['confirmPassword'] })`. */
function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  const password = group.get('password')?.value;
  const confirm = group.get('confirmPassword')?.value;
  return password === confirm ? null : { passwordsMismatch: true };
}

/** Port of frontend/src/pages/auth/RegisterPage.tsx; validation messages match schema.ts. */
@Component({
  selector: 'app-register-page',
  imports: [ReactiveFormsModule, RouterLink, Icon, PasswordChecklist],
  templateUrl: './register-page.html',
  styleUrl: './auth-page.css',
})
export class RegisterPage {
  private readonly fb = inject(FormBuilder);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly store = inject(AuthStore);
  private readonly payments = inject(GuestCheckoutService);
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly trial = this.query.get('trial');
  /** Where to go once the account exists, e.g. a pricing button's checkout; see safeNext(). */
  private readonly next = safeNext(this.query.get('next'));
  protected readonly buying = buyingPlan(this.next);
  /** "Sign in" keeps `next`, so an existing account ends the trip in the same place. */
  protected readonly nextParams = {
    ...(this.next ? { next: this.next } : {}),
    ...(this.trial ? { trial: this.trial } : {}),
  };

  protected readonly LoaderCircle = LoaderCircle;
  protected readonly pending = signal(false);
  protected readonly step = signal<0 | 1>(0);
  protected readonly showPassword = signal(false);
  protected readonly formError = signal('');
  protected readonly entryTrial = inject(EntryTrialOffer);
  protected readonly form = this.fb.nonNullable.group(
    {
      full_name: ['', [Validators.required, Validators.minLength(2)]],
      phone: ['', [Validators.required, Validators.minLength(7), Validators.maxLength(50)]],
      parent_phone: ['', [Validators.required, Validators.minLength(7), Validators.maxLength(50)]],
      email: ['', [Validators.required, Validators.email]],
      password: [
        '',
        [
          Validators.required,
          Validators.minLength(8),
          Validators.maxLength(72),
          (control: AbstractControl) =>
            passwordMeetsRules(control.value) ? null : { weakPassword: true },
        ],
      ],
      confirmPassword: [''],
    },
    { validators: passwordsMatch },
  );
  /** Live password value for the checklist (mode: 'onChange' in the React form). */
  protected readonly password = toSignal(this.form.controls.password.valueChanges, {
    initialValue: '',
  });
  protected readonly touched = signal<Set<Field>>(new Set());

  /**
   * A landing-page guest who has paid: the code from `?claim=` (Payme's return, the claim page),
   * else the one this browser kept at checkout. Sent only once the server says it is paid, so a
   * pending or spent code never turns a registration into a 400.
   */
  private readonly claimCode = this.query.get('claim') ?? readGuestClaim()?.code ?? null;
  protected readonly paidOrder = signal<GuestOrderStatus | null>(null);
  protected readonly paidPlan = computed(() => {
    const o = this.paidOrder();
    return o ? TIER_LABELS[o.tier] : '';
  });

  constructor() {
    this.entryTrial.load();
    if (!this.claimCode) return;
    const code = this.claimCode;
    this.payments.guestStatus(code).subscribe({
      next: (order) => {
        if (order.status !== 'paid') return;
        this.paidOrder.set(order);
        const c = this.form.controls;
        if (!c.full_name.value && order.guest_name) c.full_name.setValue(order.guest_name);
        if (!c.phone.value && order.guest_phone) c.phone.setValue(order.guest_phone);
      },
      error: () => {},
    });
  }

  protected error(field: Field): string | null {
    if (!this.touched().has(field)) return null;
    const control = this.form.controls[field];
    switch (field) {
      case 'full_name':
        return control.invalid ? 'Full name must be at least 2 characters' : null;
      case 'phone':
        return control.hasError('maxlength')
          ? 'Phone number too long'
          : control.invalid
            ? 'Phone number is required'
            : null;
      case 'parent_phone':
        return control.hasError('maxlength')
          ? 'Phone number too long'
          : control.invalid
            ? "A parent's phone number is required"
            : null;
      case 'email':
        return control.invalid ? 'Invalid email address' : null;
      case 'password':
        return control.hasError('maxlength')
          ? 'Password cannot exceed 72 characters'
          : control.hasError('weakPassword') && control.value.length >= 8
            ? 'Use uppercase and lowercase letters, and a number'
            : control.invalid
              ? 'Password must be at least 8 characters'
              : null;
      case 'confirmPassword':
        return this.form.hasError('passwordsMismatch') ? "Passwords don't match" : null;
    }
  }

  protected touch(field: Field): void {
    this.touched.update((set) => new Set(set).add(field));
  }

  protected continue(): void {
    this.form.controls.email.setValue(this.form.controls.email.value.trim());
    for (const field of ['email', 'password', 'confirmPassword'] as Field[]) this.touch(field);
    const c = this.form.controls;
    if (
      c.email.invalid ||
      c.password.invalid ||
      c.confirmPassword.invalid ||
      this.form.hasError('passwordsMismatch')
    )
      return;
    this.formError.set('');
    this.step.set(1);
    requestAnimationFrame(() => document.getElementById('full_name')?.focus());
  }

  protected submit(): void {
    if (this.step() === 0) {
      this.continue();
      return;
    }
    this.formError.set('');
    for (const field of ['full_name', 'phone', 'parent_phone', 'email'] as const)
      this.form.controls[field].setValue(this.form.controls[field].value.trim());
    this.touched.set(
      new Set<Field>([
        'full_name',
        'phone',
        'parent_phone',
        'email',
        'password',
        'confirmPassword',
      ]),
    );
    if (this.form.invalid || this.pending()) return;
    this.pending.set(true);
    const { confirmPassword: _confirm, ...data } = this.form.getRawValue();
    const claim = this.paidOrder() ? this.claimCode : null;
    this.auth.register(claim ? { ...data, claim_code: claim } : data).subscribe({
      next: () => {
        metaEvent('CompleteRegistration');
        this.signInAfterRegistering(data.email, data.password, !!claim);
      },
      error: (err) => {
        this.pending.set(false);
        this.formError.set(
          apiErrorMessage(err, 'Could not create your account. Please try again.'),
        );
        this.toast.toast({
          variant: 'destructive',
          title: 'Registration failed',
          description: apiErrorMessage(err, 'Something went wrong'),
        });
      },
    });
  }

  /**
   * Something is waiting on the other side of this form: the plan a guest already paid for, or
   * the checkout a pricing button sent them from. Going through the sign-in form again would only
   * be one more page in the way. Should the sign-in fail, the account still exists, so the login
   * page (with the same `next`) is a safe place to land.
   */
  private signInAfterRegistering(email: string, password: string, claimed: boolean): void {
    if (claimed) writeGuestClaim(null);
    // A paid plan is already on the account: the checkout `next` points at would sell it again.
    const to = claimed
      ? '/dashboard'
      : this.trial
        ? '/trial/results?token=' + encodeURIComponent(this.trial)
        : (this.next ?? '/dashboard');
    const fallback = () => {
      this.pending.set(false);
      localStorage.removeItem(TOKEN_KEY);
      this.toast.toast({
        title: 'Account created',
        description: claimed ? 'Your plan is on it. Sign in to start.' : 'Sign in to continue.',
      });
      void this.router.navigate(['/login'], { queryParams: claimed ? {} : this.nextParams });
    };
    this.auth.login({ email, password }).subscribe({
      next: (res) => {
        localStorage.setItem(TOKEN_KEY, res.access_token);
        this.auth.getMe().subscribe({
          next: (user) => {
            this.store.setAuth(user, res.access_token);
            this.toast.toast({
              title: 'Welcome!',
              description: claimed
                ? `${this.paidPlan()} is active on your account.`
                : 'Your account is ready.',
            });
            void this.router.navigateByUrl(to);
          },
          error: fallback,
        });
      },
      error: fallback,
    });
  }
}

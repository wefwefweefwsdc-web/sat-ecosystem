import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LoaderCircle } from 'lucide';
import { AuthService, AuthStore, TOKEN_KEY, homeFor } from '@core/auth';
import { apiErrorMessage } from '@core/api/api-error';
import { Icon, ToastService } from '@ui';
import { EntryTrialOffer } from '@core/payments/entry-trial-offer';
import { buyingPlan, safeNext } from './next-url';

/** Port of frontend/src/pages/auth/LoginPage.tsx (react-hook-form + zod → Reactive Forms). */
@Component({
  selector: 'app-login-page',
  imports: [ReactiveFormsModule, RouterLink, Icon],
  templateUrl: './login-page.html',
  styleUrl: './auth-page.css',
})
export class LoginPage {
  private readonly fb = inject(FormBuilder);
  private readonly auth = inject(AuthService);
  private readonly store = inject(AuthStore);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly trial = this.query.get('trial');
  /** Where the sign-in was asked for from (role guard, expired session); see safeNext(). */
  private readonly next = safeNext(this.query.get('next'));
  /** A landing-page pricing button's plan: the checkout opens once they are signed in. */
  protected readonly buying = buyingPlan(this.next);
  /** "Sign up" keeps `next`, so a new account ends the trip in the same place. */
  protected readonly nextParams = {
    ...(this.next ? { next: this.next } : {}),
    ...(this.trial ? { trial: this.trial } : {}),
  };

  protected readonly LoaderCircle = LoaderCircle;
  protected readonly pending = signal(false);
  protected readonly showPassword = signal(false);
  protected readonly formError = signal('');
  protected readonly entryTrial = inject(EntryTrialOffer);
  constructor() {
    this.entryTrial.load();
  }
  protected readonly submitted = signal(false);
  protected readonly form = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required]],
  });

  protected error(field: 'email' | 'password'): string | null {
    const control = this.form.controls[field];
    if (!this.submitted() || control.valid) return null;
    if (field === 'email') return 'Invalid email address';
    return 'Password is required';
  }

  protected submit(): void {
    this.form.controls.email.setValue(this.form.controls.email.value.trim());
    this.submitted.set(true);
    this.formError.set('');
    if (this.form.invalid || this.pending()) return;
    this.pending.set(true);
    const credentials = this.form.getRawValue();
    this.auth.login(credentials).subscribe({
      next: (res) => {
        localStorage.setItem(TOKEN_KEY, res.access_token);
        this.auth.getMe().subscribe({
          next: (user) => {
            this.store.setAuth(user, res.access_token);
            this.toast.toast({
              title: 'Welcome back!',
              description: 'You have successfully logged in.',
            });
            this.pending.set(false);
            if (this.trial)
              void this.router.navigateByUrl(
                '/trial/results?token=' + encodeURIComponent(this.trial),
              );
            else if (this.next) void this.router.navigateByUrl(this.next);
            else void this.router.navigateByUrl(homeFor(user.role));
          },
          error: () => {
            localStorage.removeItem(TOKEN_KEY);
            this.pending.set(false);
            this.formError.set('Could not retrieve your account. Please try again.');
            this.toast.toast({
              variant: 'destructive',
              title: 'Login failed',
              description: 'Could not retrieve user information. Please try again.',
            });
          },
        });
      },
      error: (err) => {
        this.pending.set(false);
        this.formError.set(apiErrorMessage(err, 'Invalid email or password'));
        this.toast.toast({
          variant: 'destructive',
          title: 'Login failed',
          description: apiErrorMessage(err, 'Invalid email or password'),
        });
      },
    });
  }
}

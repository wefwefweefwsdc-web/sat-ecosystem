import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Check, LoaderCircle } from 'lucide';
import { AuthService } from '@core/auth';
import { apiErrorMessage } from '@core/api/api-error';
import { Button, CARD, Icon, Input, ToastService } from '@ui';
import { PasswordChecklist, passwordMeetsRules } from './password-checklist';

/** Port of frontend/src/pages/auth/ResetPasswordPage.tsx. */
@Component({
  selector: 'app-reset-password-page',
  imports: [FormsModule, RouterLink, Icon, Button, Input, PasswordChecklist, ...CARD],
  templateUrl: './reset-password-page.html',
})
export class ResetPasswordPage {
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly token = inject(ActivatedRoute).snapshot.queryParamMap.get('token') ?? '';

  protected readonly Check = Check;
  protected readonly LoaderCircle = LoaderCircle;
  protected readonly password = signal('');
  protected readonly confirm = signal('');
  protected readonly pending = signal(false);
  protected readonly done = signal(false);
  protected readonly mismatch = computed(() => this.confirm() !== '' && this.password() !== this.confirm());
  protected readonly canSubmit = computed(
    () => !!this.token && passwordMeetsRules(this.password()) && this.password() === this.confirm() && !this.pending(),
  );

  constructor() {
    if (!this.token) {
      this.toast.toast({ variant: 'destructive', title: 'Invalid link', description: 'No reset token found.' });
    }
  }

  protected submit(): void {
    if (!this.canSubmit()) return;
    this.pending.set(true);
    this.auth.resetPassword(this.token, this.password()).subscribe({
      next: () => {
        this.pending.set(false);
        this.done.set(true);
        setTimeout(() => void this.router.navigateByUrl('/login'), 3000);
      },
      error: (err) => {
        this.pending.set(false);
        this.toast.toast({
          variant: 'destructive',
          title: 'Reset failed',
          description: apiErrorMessage(err, 'Invalid or expired reset link.'),
        });
      },
    });
  }
}

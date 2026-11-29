import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { LoaderCircle, Mail } from 'lucide';
import { AuthService } from '@core/auth';
import { Button, CARD, Icon, Input, ToastService } from '@ui';

/** Port of frontend/src/pages/auth/ForgotPasswordPage.tsx. */
@Component({
  selector: 'app-forgot-password-page',
  imports: [FormsModule, RouterLink, Icon, Button, Input, ...CARD],
  template: `
    <div class="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      @if (sent()) {
        <div appCard class="w-full max-w-md text-center">
          <div appCardHeader>
            <div class="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-green-100">
              <svg [appIcon]="Mail" class="h-6 w-6 text-green-600"></svg>
            </div>
            <h3 appCardTitle class="text-2xl font-bold">Check your email</h3>
            <p appCardDescription>
              If <strong>{{ email }}</strong> is registered, you will receive a password reset link shortly. Check your spam
              folder if you don't see it.
            </p>
          </div>
          <div appCardContent>
            <a routerLink="/login" class="text-sm text-brand-600 hover:underline">Back to sign in</a>
          </div>
        </div>
      } @else {
        <div appCard class="w-full max-w-md">
          <div appCardHeader class="space-y-1">
            <h3 appCardTitle class="text-2xl font-bold text-center">Forgot password?</h3>
            <p appCardDescription class="text-center">Enter your email and we'll send you a reset link.</p>
          </div>
          <div appCardContent>
            <form (ngSubmit)="submit()" class="space-y-4">
              <div class="space-y-2">
                <label for="email" class="text-sm font-medium">Email</label>
                <input appInput id="email" type="email" name="email" placeholder="name@example.com" [(ngModel)]="email" required />
              </div>
              <button appButton type="submit" class="w-full" [disabled]="pending() || !email">
                @if (pending()) {
                  <svg [appIcon]="LoaderCircle" class="mr-2 h-4 w-4 animate-spin"></svg>
                }
                Send reset link
              </button>
            </form>
            <div class="mt-4 text-center text-sm">
              <a routerLink="/login" class="text-brand-600 hover:underline">Back to sign in</a>
            </div>
          </div>
        </div>
      }
    </div>
  `,
})
export class ForgotPasswordPage {
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);
  protected readonly Mail = Mail;
  protected readonly LoaderCircle = LoaderCircle;
  protected email = '';
  protected readonly pending = signal(false);
  protected readonly sent = signal(false);

  protected submit(): void {
    if (!this.email || this.pending()) return;
    this.pending.set(true);
    this.auth.forgotPassword(this.email).subscribe({
      next: () => {
        this.pending.set(false);
        this.sent.set(true);
      },
      error: () => {
        this.pending.set(false);
        this.toast.toast({ variant: 'destructive', title: 'Something went wrong', description: 'Please try again later.' });
      },
    });
  }
}

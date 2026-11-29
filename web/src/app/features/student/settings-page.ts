import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import {
  AbstractControl,
  FormBuilder,
  FormControl,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Check, CheckCheck, Copy, Eye, EyeOff, LoaderCircle, Lock, Send, Shield, X } from 'lucide';
import { Button, Icon, Input, Label } from '@ui';
import { AuthService } from '@core/auth';
import { TelegramService } from '@core/leaderboard';
import { apiErrorMessage } from '@core/api/api-error';

/**
 * Port of frontend/src/pages/student/SettingsPage.tsx — password change + Telegram linking.
 *
 * React Query's `telegram-status` query becomes one explicit reload after disconnect, and the
 * password POST goes through AuthService.changePassword instead of the axios instance.
 */

/** zod's uppercase check, kept separate so the message order matches the schema's. */
function hasUppercase(control: AbstractControl): ValidationErrors | null {
  const value = control.value as string;
  return !value || /[A-Z]/.test(value) ? null : { uppercase: true };
}

/** zod's digit check. */
function hasDigit(control: AbstractControl): ValidationErrors | null {
  const value = control.value as string;
  return !value || /[0-9]/.test(value) ? null : { digit: true };
}

/** zod's `.refine(d => d.new_password === d.confirm_password, { path: ['confirm_password'] })`. */
function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  const next = group.get('new_password')?.value;
  const confirm = group.get('confirm_password')?.value;
  return next === confirm ? null : { passwordsMismatch: true };
}

/**
 * The inner PasswordInput of the React page: one field with its own show/hide eye toggle.
 * It takes the FormControl directly because the parent owns the group.
 */
@Component({
  selector: 'app-password-field',
  imports: [ReactiveFormsModule, Icon, Input],
  template: `
    <div class="space-y-1.5">
      <div class="relative">
        <input
          appInput
          [id]="fieldId()"
          [type]="show() ? 'text' : 'password'"
          [placeholder]="placeholder()"
          [formControl]="control()"
          class="border-0 bg-muted/40 pr-10 focus-visible:ring-1"
        />
        <button
          type="button"
          (click)="show.set(!show())"
          class="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
        >
          <svg [appIcon]="show() ? EyeOff : Eye" class="h-4 w-4"></svg>
        </button>
      </div>
      @if (error()) {
        <p class="text-xs text-destructive">{{ error() }}</p>
      }
    </div>
  `,
})
export class PasswordField {
  readonly fieldId = input.required<string>({ alias: 'id' });
  readonly placeholder = input('');
  readonly control = input.required<FormControl<string>>();
  readonly error = input<string | null>(null);

  protected readonly show = signal(false);
  protected readonly Eye = Eye;
  protected readonly EyeOff = EyeOff;
}

const BOT_URL = 'https://t.me/aidomla_bot';

/** Port of the TelegramConnectCard at the bottom of SettingsPage.tsx. */
@Component({
  selector: 'app-telegram-connect-card',
  imports: [Button, Icon],
  template: `
    <div class="overflow-hidden rounded-2xl border bg-card">
      <div class="flex items-center gap-3 border-b bg-muted/30 px-5 py-4">
        <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/10">
          <svg [appIcon]="Send" class="h-4 w-4 text-sky-500"></svg>
        </div>
        <div>
          <p class="text-sm font-semibold">Telegram Notifications</p>
          <p class="text-xs text-muted-foreground">Get study reminders and news via Telegram</p>
        </div>
        @if (connected()) {
          <span
            class="ml-auto rounded-full bg-green-100 px-2.5 py-1 text-xs font-medium text-green-700 dark:bg-green-900/30 dark:text-green-400"
          >
            Connected
          </span>
        }
      </div>

      <div class="space-y-4 px-5 py-4">
        @if (connected()) {
          <div class="space-y-3">
            <p class="text-sm text-muted-foreground">
              Your Telegram account is linked. You will receive study plan reminders and platform
              news.
            </p>
            <button
              appButton
              variant="outline"
              size="sm"
              class="border-destructive/30 text-destructive hover:bg-destructive/5"
              [disabled]="disconnecting()"
              (click)="disconnect()"
            >
              @if (disconnecting()) {
                <svg [appIcon]="LoaderCircle" class="mr-2 h-3.5 w-3.5 animate-spin"></svg>
              } @else {
                <svg [appIcon]="X" class="mr-2 h-3.5 w-3.5"></svg>
              }
              Disconnect Telegram
            </button>
          </div>
        } @else if (code()) {
          <div class="space-y-3">
            <p class="text-sm text-muted-foreground">
              Open
              <a
                [href]="botUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="font-medium text-sky-500 hover:underline"
                >&#64;aidomla_bot</a
              >
              on Telegram and send this code:
            </p>
            <div class="flex items-center gap-2">
              <div
                class="flex-1 select-all rounded-xl bg-muted py-3 text-center font-mono text-3xl font-bold tracking-widest"
              >
                {{ code() }}
              </div>
              <button
                type="button"
                (click)="copy()"
                class="rounded-lg border p-2.5 transition-colors hover:bg-muted"
                title="Copy code"
              >
                @if (copied()) {
                  <svg [appIcon]="CheckCheck" class="h-4 w-4 text-green-500"></svg>
                } @else {
                  <svg [appIcon]="Copy" class="h-4 w-4 text-muted-foreground"></svg>
                }
              </button>
            </div>
            <p class="text-center text-xs text-muted-foreground">Code expires in 10 minutes</p>
            <a
              [href]="botUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 py-2.5 text-sm font-medium text-white transition-colors hover:bg-sky-600"
            >
              <svg [appIcon]="Send" class="h-4 w-4"></svg>
              Open &#64;aidomla_bot
            </a>
          </div>
        } @else {
          <div class="space-y-3">
            <p class="text-sm text-muted-foreground">
              Connect your Telegram to receive daily study reminders, exam countdown alerts, and
              platform news from <strong>&#64;aidomla_bot</strong>.
            </p>
            <button
              appButton
              class="bg-sky-500 text-white hover:bg-sky-600"
              [disabled]="requesting()"
              (click)="requestCode()"
            >
              @if (requesting()) {
                <svg [appIcon]="LoaderCircle" class="mr-2 h-4 w-4 animate-spin"></svg>
              } @else {
                <svg [appIcon]="Send" class="mr-2 h-4 w-4"></svg>
              }
              Connect Telegram
            </button>
          </div>
        }
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class TelegramConnectCard {
  private readonly telegram = inject(TelegramService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Send = Send;
  protected readonly X = X;
  protected readonly Copy = Copy;
  protected readonly CheckCheck = CheckCheck;
  protected readonly LoaderCircle = LoaderCircle;
  protected readonly botUrl = BOT_URL;

  private readonly status = signal<{ connected: boolean } | null>(null);
  protected readonly connected = computed(() => this.status()?.connected ?? false);
  protected readonly code = signal<string | null>(null);
  protected readonly copied = signal(false);
  protected readonly requesting = signal(false);
  protected readonly disconnecting = signal(false);

  private copiedTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.loadStatus();
    this.destroyRef.onDestroy(() => {
      if (this.copiedTimer !== null) clearTimeout(this.copiedTimer);
    });
  }

  private loadStatus(): void {
    this.telegram
      .status()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (status) => this.status.set(status),
        error: () => this.status.set(null),
      });
  }

  protected requestCode(): void {
    this.requesting.set(true);
    this.telegram
      .requestCode()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.requesting.set(false);
          this.code.set(data.code);
        },
        error: () => this.requesting.set(false),
      });
  }

  protected disconnect(): void {
    this.disconnecting.set(true);
    this.telegram
      .disconnect()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.disconnecting.set(false);
          this.code.set(null);
          this.loadStatus();
        },
        error: () => this.disconnecting.set(false),
      });
  }

  protected copy(): void {
    const code = this.code();
    if (!code) return;
    void navigator.clipboard.writeText(code);
    this.copied.set(true);
    if (this.copiedTimer !== null) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => this.copied.set(false), 2000);
  }
}

type Field = 'current_password' | 'new_password' | 'confirm_password';

@Component({
  selector: 'app-settings-page',
  imports: [ReactiveFormsModule, Button, Icon, Label, PasswordField, TelegramConnectCard],
  template: `
    <div class="mx-auto max-w-2xl space-y-8">
      <!-- Header -->
      <div>
        <h1 class="text-2xl font-bold tracking-tight">Settings</h1>
        <p class="mt-1 text-sm text-muted-foreground">Manage your account security</p>
      </div>

      <!-- Password change card -->
      <div class="overflow-hidden rounded-2xl border bg-card">
        <div class="flex items-center gap-3 border-b bg-muted/30 px-5 py-4">
          <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
            <svg [appIcon]="Shield" class="h-4 w-4 text-primary"></svg>
          </div>
          <div>
            <p class="text-sm font-semibold">Change Password</p>
            <p class="text-xs text-muted-foreground">Keep your account secure</p>
          </div>
        </div>

        <form [formGroup]="form" (ngSubmit)="submit()" class="divide-y">
          <div class="space-y-1.5 px-5 py-4">
            <label
              appLabel
              for="current_password"
              class="flex items-center gap-2 text-sm font-medium"
            >
              <svg [appIcon]="Lock" class="h-3.5 w-3.5 text-muted-foreground"></svg>
              Current Password
            </label>
            <app-password-field
              id="current_password"
              placeholder="Enter your current password"
              [control]="form.controls.current_password"
              [error]="error('current_password')"
            />
          </div>

          <div class="space-y-1.5 px-5 py-4">
            <label appLabel for="new_password" class="flex items-center gap-2 text-sm font-medium">
              <svg [appIcon]="Lock" class="h-3.5 w-3.5 text-muted-foreground"></svg>
              New Password
            </label>
            <app-password-field
              id="new_password"
              placeholder="Min 8 chars, 1 uppercase, 1 number"
              [control]="form.controls.new_password"
              [error]="error('new_password')"
            />
          </div>

          <div class="space-y-1.5 px-5 py-4">
            <label
              appLabel
              for="confirm_password"
              class="flex items-center gap-2 text-sm font-medium"
            >
              <svg [appIcon]="Lock" class="h-3.5 w-3.5 text-muted-foreground"></svg>
              Confirm New Password
            </label>
            <app-password-field
              id="confirm_password"
              placeholder="Repeat your new password"
              [control]="form.controls.confirm_password"
              [error]="error('confirm_password')"
            />
          </div>

          <div class="space-y-3 px-5 py-4">
            @if (apiError()) {
              <p class="rounded-xl bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
                {{ apiError() }}
              </p>
            }
            @if (saved()) {
              <p
                class="flex items-center gap-2 rounded-xl bg-green-50 px-4 py-2.5 text-sm text-green-700 dark:bg-green-900/20 dark:text-green-400"
              >
                <svg [appIcon]="Check" class="h-4 w-4"></svg>
                Password changed successfully!
              </p>
            }
            <button appButton type="submit" [disabled]="submitting()">
              @if (submitting()) {
                <svg [appIcon]="LoaderCircle" class="mr-2 h-4 w-4 animate-spin"></svg>
                Updating…
              } @else {
                Update Password
              }
            </button>
          </div>
        </form>
      </div>

      <!-- Telegram connect card -->
      <app-telegram-connect-card />
    </div>
  `,
  host: { class: 'contents' },
})
export class SettingsPage {
  private readonly fb = inject(FormBuilder);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Shield = Shield;
  protected readonly Lock = Lock;
  protected readonly Check = Check;
  protected readonly LoaderCircle = LoaderCircle;

  protected readonly saved = signal(false);
  protected readonly apiError = signal('');
  protected readonly submitting = signal(false);

  protected readonly form = this.fb.nonNullable.group(
    {
      current_password: ['', [Validators.required]],
      new_password: ['', [Validators.required, Validators.minLength(8), hasUppercase, hasDigit]],
      confirm_password: ['', [Validators.required]],
    },
    { validators: passwordsMatch },
  );

  /** react-hook-form's default mode: nothing is red until Submit, then it revalidates live. */
  private readonly submitted = signal(false);
  private savedTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.savedTimer !== null) clearTimeout(this.savedTimer);
    });
  }

  protected error(field: Field): string | null {
    if (!this.submitted()) return null;
    const control = this.form.controls[field];
    switch (field) {
      case 'current_password':
        return control.hasError('required') ? 'Current password is required' : null;
      case 'new_password':
        // zod reports the first failing check in schema order: length, uppercase, digit.
        if (control.hasError('required') || control.hasError('minlength'))
          return 'At least 8 characters';
        if (control.hasError('uppercase')) return 'Must contain an uppercase letter';
        if (control.hasError('digit')) return 'Must contain a number';
        return null;
      case 'confirm_password':
        if (control.hasError('required')) return 'Please confirm your password';
        // zod runs the object-level refine only once every field passes on its own.
        if (this.form.controls.current_password.valid && this.form.controls.new_password.valid)
          return this.form.hasError('passwordsMismatch') ? 'Passwords do not match' : null;
        return null;
    }
  }

  protected submit(): void {
    this.submitted.set(true);
    if (this.form.invalid || this.submitting()) return;

    this.apiError.set('');
    this.saved.set(false);
    this.submitting.set(true);

    const { current_password, new_password } = this.form.getRawValue();
    this.auth
      .changePassword(current_password, new_password)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.submitting.set(false);
          this.saved.set(true);
          this.form.reset();
          this.submitted.set(false);
          if (this.savedTimer !== null) clearTimeout(this.savedTimer);
          this.savedTimer = setTimeout(() => this.saved.set(false), 4000);
        },
        error: (err) => {
          this.submitting.set(false);
          const message = apiErrorMessage(err, 'Failed to change password. Please try again.');
          this.apiError.set(
            message === 'Current password is incorrect'
              ? 'The current password you entered is wrong.'
              : message,
          );
        },
      });
  }
}

import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Camera, Check, LoaderCircle, Mail, Phone, User } from 'lucide';
import { Avatar, Button, Icon, Input, Label } from '@ui';
import { AuthStore } from '@core/auth';
import { apiErrorMessage } from '@core/api/api-error';
import { UserService } from '@core/users';

/**
 * Port of frontend/src/pages/student/ProfilePage.tsx.
 *
 * zod's `z.string().url()` becomes Angular's pattern validator over the same shape, and the
 * "Saved!" state still reverts after three seconds.
 */

/** Matches zod's url() closely enough for a pasted image link: scheme + host. */
const URL_PATTERN = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;

@Component({
  selector: 'app-profile-page',
  imports: [ReactiveFormsModule, Avatar, Button, Icon, Input, Label],
  template: `
    <div class="mx-auto max-w-2xl space-y-8">
      <!-- Header -->
      <div>
        <h1 class="text-2xl font-bold tracking-tight">Profile</h1>
        <p class="mt-1 text-sm text-muted-foreground">Manage your personal information</p>
      </div>

      <form [formGroup]="form" (ngSubmit)="submit()" class="space-y-6">
        <!-- Avatar preview -->
        <div class="flex items-center gap-5 rounded-2xl border bg-card p-5">
          <app-avatar
            [src]="user()?.avatar_url ?? ''"
            [alt]="user()?.full_name ?? ''"
            class="h-16 w-16 border-2 border-primary/10"
            fallbackClass="bg-primary/5 text-primary text-xl font-bold"
          >
            {{ initials() }}
          </app-avatar>
          <div class="min-w-0 flex-1">
            <p class="font-semibold">{{ user()?.full_name || 'Student' }}</p>
            <p class="text-sm text-muted-foreground">{{ user()?.email }}</p>
            <p class="mt-0.5 text-xs capitalize text-muted-foreground">{{ user()?.role }}</p>
          </div>
          <div class="text-muted-foreground">
            <svg [appIcon]="Camera" class="h-5 w-5"></svg>
          </div>
        </div>

        <!-- Fields -->
        <div class="divide-y rounded-2xl border bg-card">
          <!-- Full name -->
          <div class="space-y-1.5 px-5 py-4">
            <label appLabel for="full_name" class="flex items-center gap-2 text-sm font-medium">
              <svg [appIcon]="User" class="h-3.5 w-3.5 text-muted-foreground"></svg>
              Full Name
            </label>
            <input
              appInput
              id="full_name"
              formControlName="full_name"
              placeholder="Your full name"
              class="border-0 bg-muted/40 focus-visible:ring-1"
            />
            @if (error('full_name'); as message) {
              <p class="text-xs text-destructive">{{ message }}</p>
            }
          </div>

          <!-- Email (read-only) -->
          <div class="space-y-1.5 px-5 py-4">
            <label appLabel class="flex items-center gap-2 text-sm font-medium">
              <svg [appIcon]="Mail" class="h-3.5 w-3.5 text-muted-foreground"></svg>
              Email
              <span
                class="ml-auto rounded-full bg-muted px-2 py-0.5 text-[10px] font-normal text-muted-foreground"
              >
                Read-only
              </span>
            </label>
            <input
              appInput
              [value]="user()?.email ?? ''"
              disabled
              class="border-0 bg-muted/40 opacity-60"
            />
          </div>

          <!-- Phone -->
          <div class="space-y-1.5 px-5 py-4">
            <label appLabel for="phone" class="flex items-center gap-2 text-sm font-medium">
              <svg [appIcon]="Phone" class="h-3.5 w-3.5 text-muted-foreground"></svg>
              Phone
            </label>
            <input
              appInput
              id="phone"
              formControlName="phone"
              placeholder="+998 90 123 45 67"
              class="border-0 bg-muted/40 focus-visible:ring-1"
            />
            @if (error('phone'); as message) {
              <p class="text-xs text-destructive">{{ message }}</p>
            }
          </div>

          <!-- Avatar URL -->
          <div class="space-y-1.5 px-5 py-4">
            <label appLabel for="avatar_url" class="flex items-center gap-2 text-sm font-medium">
              <svg [appIcon]="Camera" class="h-3.5 w-3.5 text-muted-foreground"></svg>
              Avatar URL
            </label>
            <input
              appInput
              id="avatar_url"
              formControlName="avatar_url"
              placeholder="https://example.com/photo.jpg"
              class="border-0 bg-muted/40 focus-visible:ring-1"
            />
            @if (error('avatar_url'); as message) {
              <p class="text-xs text-destructive">{{ message }}</p>
            }
            <p class="text-[11px] text-muted-foreground">
              Paste a direct link to your profile photo
            </p>
          </div>
        </div>

        @if (apiError()) {
          <p class="rounded-xl bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
            {{ apiError() }}
          </p>
        }

        <button
          appButton
          type="submit"
          [disabled]="submitting()"
          [class]="saved() ? 'bg-green-600 hover:bg-green-700' : ''"
        >
          @if (submitting()) {
            <svg [appIcon]="LoaderCircle" class="mr-2 h-4 w-4 animate-spin"></svg>
            Saving…
          } @else if (saved()) {
            <svg [appIcon]="Check" class="mr-2 h-4 w-4"></svg>
            Saved!
          } @else {
            Save Changes
          }
        </button>
      </form>
    </div>
  `,
  host: { class: 'contents' },
})
export class ProfilePage {
  private readonly fb = inject(FormBuilder);
  private readonly users = inject(UserService);
  private readonly auth = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly User = User;
  protected readonly Mail = Mail;
  protected readonly Phone = Phone;
  protected readonly Camera = Camera;
  protected readonly Check = Check;
  protected readonly LoaderCircle = LoaderCircle;

  protected readonly user = this.auth.user;
  protected readonly saved = signal(false);
  protected readonly submitting = signal(false);
  protected readonly apiError = signal('');

  /** The phone is never sent down with the user, so React started it empty too. */
  protected readonly form = this.fb.nonNullable.group({
    full_name: [
      this.auth.user()?.full_name ?? '',
      [Validators.required, Validators.maxLength(255)],
    ],
    phone: ['', [Validators.maxLength(50)]],
    avatar_url: [
      this.auth.user()?.avatar_url ?? '',
      [Validators.maxLength(500), Validators.pattern(URL_PATTERN)],
    ],
  });

  /** React's form validates on submit, so nothing is red until Save is pressed once. */
  private readonly submitted = signal(false);
  private savedTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly initials = computed(() => {
    const name = this.user()?.full_name;
    if (!name) return 'S';
    return name
      .split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.savedTimer !== null) clearTimeout(this.savedTimer);
    });
  }

  protected error(field: 'full_name' | 'phone' | 'avatar_url'): string | null {
    if (!this.submitted()) return null;
    const control = this.form.controls[field];
    if (control.valid) return null;
    switch (field) {
      case 'full_name':
        return control.hasError('maxlength')
          ? 'String must contain at most 255 character(s)'
          : 'Name is required';
      case 'phone':
        return 'String must contain at most 50 character(s)';
      case 'avatar_url':
        return control.hasError('maxlength')
          ? 'String must contain at most 500 character(s)'
          : 'Must be a valid URL';
    }
  }

  protected submit(): void {
    this.submitted.set(true);
    // An empty avatar URL stays allowed — zod's `.or(z.literal(''))`, and Angular's
    // pattern/maxLength validators already pass an empty value.
    if (this.form.invalid || this.submitting()) return;

    this.apiError.set('');
    this.saved.set(false);
    this.submitting.set(true);

    const data = this.form.getRawValue();
    this.users
      .updateMe({
        full_name: data.full_name || null,
        phone: data.phone || null,
        avatar_url: data.avatar_url || null,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.submitting.set(false);
          const user = this.auth.user();
          const token = this.auth.token();
          if (user && token) this.auth.setAuth({ ...user, ...updated }, token);
          this.saved.set(true);
          if (this.savedTimer !== null) clearTimeout(this.savedTimer);
          this.savedTimer = setTimeout(() => this.saved.set(false), 3000);
        },
        error: (err) => {
          this.submitting.set(false);
          this.apiError.set(apiErrorMessage(err, 'Failed to save. Please try again.'));
        },
      });
  }
}

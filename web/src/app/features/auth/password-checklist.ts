import { Component, computed, input } from '@angular/core';
import { Check, X } from 'lucide';
import { Icon } from '@ui';

export interface PasswordRule {
  label: string;
  test: (password: string) => boolean;
}

/** The four rules Register and Reset Password show under the password field. */
export const PASSWORD_RULES: PasswordRule[] = [
  { label: 'At least 8 characters', test: (p) => p.length >= 8 },
  { label: 'One uppercase letter (A-Z)', test: (p) => /[A-Z]/.test(p) },
  { label: 'One lowercase letter (a-z)', test: (p) => /[a-z]/.test(p) },
  { label: 'One number (0-9)', test: (p) => /\d/.test(p) },
];

export function passwordMeetsRules(password: string): boolean {
  return PASSWORD_RULES.every((rule) => rule.test(password));
}

@Component({
  selector: 'app-password-checklist',
  imports: [Icon],
  template: `
    @if (password()) {
      <ul class="mt-2 space-y-1">
        @for (rule of rules(); track rule.label) {
          <li
            class="flex items-center gap-2 text-xs"
            [style.color]="inverse() ? (rule.ok ? '#93d7bb' : '#a4b7c9') : null"
            [class.text-emerald-600]="rule.ok"
            [class.text-muted-foreground]="!rule.ok"
          >
            <svg [appIcon]="rule.ok ? Check : X" class="w-3 h-3 shrink-0"></svg>
            {{ rule.label }}
          </li>
        }
      </ul>
    }
  `,
})
export class PasswordChecklist {
  readonly password = input<string>('');
  readonly inverse = input(false);
  protected readonly Check = Check;
  protected readonly X = X;
  protected readonly rules = computed(() =>
    PASSWORD_RULES.map((r) => ({ label: r.label, ok: r.test(this.password()) })),
  );
}

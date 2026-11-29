import { Component, computed, forwardRef, input, model, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { Check } from 'lucide';
import { Icon } from './icon';
import { cn } from '../lib/utils';

/**
 * `<app-checkbox [(checked)]="agree" />` or `<app-checkbox formControlName="agree" />`.
 * A ControlValueAccessor, so Reactive Forms treats it like a native input.
 */
@Component({
  selector: 'app-checkbox',
  imports: [Icon],
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => Checkbox), multi: true }],
  template: `
    <button
      type="button"
      role="checkbox"
      [id]="id()"
      [attr.aria-checked]="checked()"
      [attr.data-state]="checked() ? 'checked' : 'unchecked'"
      [disabled]="disabled()"
      [class]="classes()"
      (click)="toggle()"
      (blur)="onTouched()"
    >
      @if (checked()) {
        <span class="flex items-center justify-center text-current">
          <svg [appIcon]="Check" class="h-4 w-4"></svg>
        </span>
      }
    </button>
  `,
  host: { class: 'inline-flex' },
})
export class Checkbox implements ControlValueAccessor {
  readonly checked = model(false);
  readonly id = input<string | undefined>(undefined);
  readonly disabledInput = input<boolean>(false, { alias: 'disabled' });
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly Check = Check;
  private readonly formDisabled = signal(false);
  protected readonly disabled = computed(() => this.disabledInput() || this.formDisabled());
  protected readonly classes = computed(() =>
    cn(
      'peer h-4 w-4 shrink-0 rounded-sm border border-primary shadow ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground',
      this.userClass(),
    ),
  );
  private onChange: (value: boolean) => void = () => {};
  protected onTouched: () => void = () => {};

  toggle(): void {
    if (this.disabled()) return;
    const next = !this.checked();
    this.checked.set(next);
    this.onChange(next);
  }

  writeValue(value: unknown): void {
    this.checked.set(!!value);
  }
  registerOnChange(fn: (value: boolean) => void): void {
    this.onChange = fn;
  }
  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }
  setDisabledState(isDisabled: boolean): void {
    this.formDisabled.set(isDisabled);
  }
}

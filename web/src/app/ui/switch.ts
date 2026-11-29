import { Component, computed, forwardRef, input, model, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { cn } from '../lib/utils';

/** `<app-switch [(checked)]="enabled" />`, also usable with formControlName. */
@Component({
  selector: 'app-switch',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => Switch), multi: true }],
  template: `
    <button
      type="button"
      role="switch"
      [id]="id()"
      [attr.aria-checked]="checked()"
      [attr.data-state]="state()"
      [disabled]="disabled()"
      [class]="classes()"
      (click)="toggle()"
      (blur)="onTouched()"
    >
      <span
        [attr.data-state]="state()"
        class="pointer-events-none block h-4 w-4 rounded-full bg-background shadow-lg ring-0 transition-transform data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0"
      ></span>
    </button>
  `,
  host: { class: 'inline-flex' },
})
export class Switch implements ControlValueAccessor {
  readonly checked = model(false);
  readonly id = input<string | undefined>(undefined);
  readonly disabledInput = input<boolean>(false, { alias: 'disabled' });
  readonly userClass = input<string>('', { alias: 'class' });
  private readonly formDisabled = signal(false);
  protected readonly disabled = computed(() => this.disabledInput() || this.formDisabled());
  protected readonly state = computed(() => (this.checked() ? 'checked' : 'unchecked'));
  protected readonly classes = computed(() =>
    cn(
      'peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=unchecked]:bg-input',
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

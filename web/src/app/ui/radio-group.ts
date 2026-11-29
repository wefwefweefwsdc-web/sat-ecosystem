import { Component, Directive, computed, forwardRef, inject, input, model, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { cn } from '../lib/utils';

/**
 * <app-radio-group [(value)]="plan">
 *   <label class="flex items-center gap-2"><button appRadioItem value="free"></button> Free</label>
 *   <label class="flex items-center gap-2"><button appRadioItem value="pro"></button> Pro</label>
 * </app-radio-group>
 */
@Component({
  selector: 'app-radio-group',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => RadioGroup), multi: true }],
  template: `<ng-content />`,
  host: { role: 'radiogroup', '[class]': 'classes()' },
})
export class RadioGroup implements ControlValueAccessor {
  readonly value = model<string | null>(null);
  readonly disabledInput = input<boolean>(false, { alias: 'disabled' });
  readonly userClass = input<string>('', { alias: 'class' });
  private readonly formDisabled = signal(false);
  readonly disabled = computed(() => this.disabledInput() || this.formDisabled());
  protected readonly classes = computed(() => cn('grid gap-2', this.userClass()));
  private onChange: (value: string | null) => void = () => {};
  onTouched: () => void = () => {};

  select(value: string): void {
    if (this.disabled()) return;
    this.value.set(value);
    this.onChange(value);
  }

  writeValue(value: unknown): void {
    this.value.set(typeof value === 'string' ? value : null);
  }
  registerOnChange(fn: (value: string | null) => void): void {
    this.onChange = fn;
  }
  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }
  setDisabledState(isDisabled: boolean): void {
    this.formDisabled.set(isDisabled);
  }
}

@Directive({
  selector: 'button[appRadioItem]',
  host: {
    type: 'button',
    role: 'radio',
    '[attr.aria-checked]': 'checked()',
    '[attr.data-state]': 'checked() ? "checked" : "unchecked"',
    '[disabled]': 'group.disabled() || disabled()',
    '[class]': 'classes()',
    '[innerHTML]': 'checked() ? DOT : ""',
    '(click)': 'group.select(value())',
    '(blur)': 'group.onTouched()',
  },
})
export class RadioItem {
  protected readonly group = inject(RadioGroup);
  readonly value = input.required<string>();
  readonly disabled = input<boolean>(false);
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly checked = computed(() => this.group.value() === this.value());
  protected readonly classes = computed(() =>
    cn(
      'aspect-square h-4 w-4 rounded-full border border-primary text-primary shadow focus:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 flex items-center justify-center',
      this.userClass(),
    ),
  );
  /** The filled circle Radix renders inside a checked item (lucide `Circle` with fill-primary). */
  protected readonly DOT =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" class="h-3.5 w-3.5 fill-primary"><circle cx="12" cy="12" r="10"></circle></svg>';
}

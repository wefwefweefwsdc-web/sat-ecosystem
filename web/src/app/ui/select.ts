import { Component, ElementRef, computed, forwardRef, input, model, signal, viewChild } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { CdkConnectedOverlay } from '@angular/cdk/overlay';
import { Check, ChevronDown } from 'lucide';
import { Icon } from './icon';
import { cn } from '../lib/utils';
import { floatPositions } from './positions';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

/**
 * `<app-select [options]="roles" placeholder="Pick a role" [(value)]="role" />`
 *
 * Deviation from shadcn: options are passed as data instead of projected <SelectItem>
 * children. That keeps the component a plain ControlValueAccessor and removes the need for
 * a content-query API; the look (trigger, popover list, check mark) is the same.
 */
@Component({
  selector: 'app-select',
  imports: [CdkConnectedOverlay, Icon],
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => Select), multi: true }],
  template: `
    <button
      #trigger
      type="button"
      role="combobox"
      [id]="id()"
      [attr.aria-expanded]="open()"
      [attr.data-placeholder]="selected() ? null : ''"
      [disabled]="disabled()"
      [class]="triggerClasses()"
      (click)="toggle()"
      (blur)="onTouched()"
      (keydown)="onTriggerKeydown($event)"
    >
      <span class="line-clamp-1 text-left">{{ selected()?.label ?? placeholder() }}</span>
      <svg [appIcon]="ChevronDown" class="h-4 w-4 opacity-50"></svg>
    </button>
    <ng-template
      cdkConnectedOverlay
      [cdkConnectedOverlayOrigin]="trigger"
      [cdkConnectedOverlayOpen]="open()"
      [cdkConnectedOverlayPositions]="positions"
      [cdkConnectedOverlayMinWidth]="triggerWidth()"
      (overlayOutsideClick)="onOutsideClick($event)"
      (overlayKeydown)="onOverlayKeydown($event)"
      (detach)="open.set(false)"
    >
      <div
        role="listbox"
        data-state="open"
        [class]="contentClasses()"
      >
        <div class="p-1">
          @for (o of options(); track o.value) {
            <div
              role="option"
              [attr.aria-selected]="o.value === value()"
              [attr.data-disabled]="o.disabled ? '' : null"
              class="relative flex w-full cursor-default select-none items-center rounded-sm py-1.5 pl-2 pr-8 text-sm outline-none hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
              (click)="choose(o)"
            >
              @if (o.value === value()) {
                <span class="absolute right-2 flex h-3.5 w-3.5 items-center justify-center">
                  <svg [appIcon]="Check" class="h-4 w-4"></svg>
                </span>
              }
              <span>{{ o.label }}</span>
            </div>
          }
        </div>
      </div>
    </ng-template>
  `,
  host: { class: 'block' },
})
export class Select implements ControlValueAccessor {
  readonly value = model<string | null>(null);
  readonly options = input<SelectOption[]>([]);
  readonly placeholder = input<string>('');
  readonly id = input<string | undefined>(undefined);
  readonly disabledInput = input<boolean>(false, { alias: 'disabled' });
  readonly userClass = input<string>('', { alias: 'class' });
  readonly contentClass = input<string>('');
  protected readonly open = signal(false);
  protected readonly ChevronDown = ChevronDown;
  protected readonly Check = Check;
  protected readonly positions = floatPositions('bottom', 'start', 4);
  private readonly trigger = viewChild.required<ElementRef<HTMLElement>>('trigger');
  private readonly formDisabled = signal(false);
  protected readonly disabled = computed(() => this.disabledInput() || this.formDisabled());
  protected readonly selected = computed(() => this.options().find((o) => o.value === this.value()) ?? null);
  protected readonly triggerWidth = computed(() => (this.open() ? this.trigger().nativeElement.offsetWidth : 0));
  protected readonly triggerClasses = computed(() =>
    cn(
      'flex h-9 w-full items-center justify-between whitespace-nowrap rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm ring-offset-background data-[placeholder]:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50 [&>span]:line-clamp-1',
      this.userClass(),
    ),
  );
  protected readonly contentClasses = computed(() =>
    cn(
      'relative z-50 max-h-96 min-w-[8rem] overflow-y-auto overflow-x-hidden rounded-md border bg-popover text-popover-foreground shadow-md data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
      this.contentClass(),
    ),
  );
  private onChange: (value: string | null) => void = () => {};
  protected onTouched: () => void = () => {};

  toggle(): void {
    if (this.disabled()) return;
    this.open.update((v) => !v);
  }

  protected choose(option: SelectOption): void {
    if (option.disabled) return;
    this.value.set(option.value);
    this.onChange(option.value);
    this.open.set(false);
  }

  protected onOutsideClick(event: MouseEvent): void {
    if (this.trigger().nativeElement.contains(event.target as Node)) return;
    this.open.set(false);
  }

  protected onOverlayKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') this.open.set(false);
  }

  protected onTriggerKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === ' ') {
      event.preventDefault();
      this.toggle();
    }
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

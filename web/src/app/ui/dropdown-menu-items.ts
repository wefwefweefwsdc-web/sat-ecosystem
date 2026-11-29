import { Component, Directive, computed, inject, input } from '@angular/core';
import { cn } from '../lib/utils';
import { DropdownMenu } from './dropdown-menu';

@Directive({
  selector: '[appDropdownMenuItem]',
  host: {
    role: 'menuitem',
    tabindex: '-1',
    '[class]': 'classes()',
    '[attr.data-disabled]': 'disabled() ? "" : null',
    '[attr.aria-disabled]': 'disabled() || null',
    '(click)': 'onClick($event)',
  },
})
export class DropdownMenuItem {
  private readonly menu = inject(DropdownMenu);
  readonly inset = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn(
      'relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none transition-colors focus:bg-accent focus:text-accent-foreground hover:bg-accent hover:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0',
      this.inset() && 'pl-8',
      this.userClass(),
    ),
  );

  protected onClick(event: Event): void {
    if (this.disabled()) {
      event.preventDefault();
      return;
    }
    this.menu.close();
  }
}

@Directive({ selector: '[appDropdownMenuLabel]', host: { '[class]': 'classes()' } })
export class DropdownMenuLabel {
  readonly inset = input<boolean>(false);
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('px-2 py-1.5 text-sm font-semibold', this.inset() && 'pl-8', this.userClass()));
}

@Component({
  selector: 'app-dropdown-menu-separator',
  template: '',
  host: { role: 'separator', '[class]': 'classes()' },
})
export class DropdownMenuSeparator {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('-mx-1 my-1 block h-px bg-muted', this.userClass()));
}

@Directive({ selector: '[appDropdownMenuShortcut]', host: { '[class]': 'classes()' } })
export class DropdownMenuShortcut {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('ml-auto text-xs tracking-widest opacity-60', this.userClass()));
}

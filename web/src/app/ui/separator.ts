import { Component, computed, input } from '@angular/core';
import { cn } from '../lib/utils';

/** `<app-separator />` or `<app-separator orientation="vertical" class="h-6" />`. */
@Component({
  selector: 'app-separator',
  template: '',
  host: {
    role: 'none',
    '[attr.aria-orientation]': 'orientation()',
    '[class]': 'classes()',
  },
})
export class Separator {
  readonly orientation = input<'horizontal' | 'vertical'>('horizontal');
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn('block shrink-0 bg-border', this.orientation() === 'horizontal' ? 'h-[1px] w-full' : 'h-full w-[1px]', this.userClass()),
  );
}

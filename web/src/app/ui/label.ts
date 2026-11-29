import { Directive, computed, input } from '@angular/core';
import { cn } from '../lib/utils';

/** `<label appLabel for="email">`. */
@Directive({
  selector: 'label[appLabel]',
  host: { '[class]': 'classes()' },
})
export class Label {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn('text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70', this.userClass()),
  );
}

import { Directive, computed, input } from '@angular/core';
import { cn } from '../lib/utils';

/**
 * Radix ScrollArea drew custom scrollbars; here the element simply scrolls natively
 * (documented deviation). `<div appScrollArea class="h-72">…</div>`.
 */
@Directive({ selector: '[appScrollArea]', host: { '[class]': 'classes()' } })
export class ScrollArea {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('relative overflow-auto', this.userClass()));
}

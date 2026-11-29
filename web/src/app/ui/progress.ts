import { Component, computed, input } from '@angular/core';
import { cn } from '../lib/utils';

/** `<app-progress [value]="42" />` (0..100). */
@Component({
  selector: 'app-progress',
  template: `<div class="h-full w-full flex-1 bg-primary transition-all" [style.transform]="transform()"></div>`,
  host: {
    role: 'progressbar',
    '[attr.aria-valuemin]': '0',
    '[attr.aria-valuemax]': '100',
    '[attr.aria-valuenow]': 'value()',
    '[class]': 'classes()',
  },
})
export class Progress {
  readonly value = input<number>(0);
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn('relative block h-2 w-full overflow-hidden rounded-full bg-primary/20', this.userClass()),
  );
  protected readonly transform = computed(() => {
    const clamped = Math.max(0, Math.min(100, this.value()));
    return 'translateX(-' + (100 - clamped) + '%)';
  });
}

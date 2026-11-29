import { Component, Directive, computed, inject, input, model } from '@angular/core';
import { cn } from '../lib/utils';

/**
 * <app-collapsible [(open)]="isOpen">
 *   <button appCollapsibleTrigger>Toggle</button>
 *   <app-collapsible-content>…</app-collapsible-content>
 * </app-collapsible>
 */
@Component({
  selector: 'app-collapsible',
  template: `<ng-content />`,
  host: { '[attr.data-state]': 'open() ? "open" : "closed"', '[class]': 'classes()' },
})
export class Collapsible {
  readonly open = model(false);
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('block', this.userClass()));

  toggle(): void {
    this.open.update((v) => !v);
  }
}

@Directive({
  selector: '[appCollapsibleTrigger]',
  host: {
    '[attr.aria-expanded]': 'collapsible.open()',
    '[attr.data-state]': 'collapsible.open() ? "open" : "closed"',
    '(click)': 'collapsible.toggle()',
  },
})
export class CollapsibleTrigger {
  protected readonly collapsible = inject(Collapsible);
}

@Component({
  selector: 'app-collapsible-content',
  template: `
    @if (collapsible.open()) {
      <ng-content />
    }
  `,
  host: { '[attr.data-state]': 'collapsible.open() ? "open" : "closed"', '[class]': 'classes()' },
})
export class CollapsibleContent {
  protected readonly collapsible = inject(Collapsible);
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('block', this.userClass()));
}

export const COLLAPSIBLE = [Collapsible, CollapsibleTrigger, CollapsibleContent] as const;

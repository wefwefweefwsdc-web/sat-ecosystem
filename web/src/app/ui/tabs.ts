import { Component, Directive, computed, inject, input, model } from '@angular/core';
import { cn } from '../lib/utils';

/**
 * <app-tabs [(value)]="tab">
 *   <div appTabsList><button appTabsTrigger value="a">A</button><button appTabsTrigger value="b">B</button></div>
 *   <app-tabs-content value="a">…</app-tabs-content>
 *   <app-tabs-content value="b">…</app-tabs-content>
 * </app-tabs>
 */
@Component({
  selector: 'app-tabs',
  template: `<ng-content />`,
  host: { '[class]': 'classes()' },
})
export class Tabs {
  readonly value = model<string>('');
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('block', this.userClass()));

  select(value: string): void {
    this.value.set(value);
  }
}

@Directive({ selector: '[appTabsList]', host: { role: 'tablist', '[class]': 'classes()' } })
export class TabsList {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn('inline-flex h-9 items-center justify-center rounded-lg bg-muted p-1 text-muted-foreground', this.userClass()),
  );
}

@Directive({
  selector: 'button[appTabsTrigger]',
  host: {
    role: 'tab',
    type: 'button',
    '[attr.aria-selected]': 'active()',
    '[attr.data-state]': 'active() ? "active" : "inactive"',
    '[class]': 'classes()',
    '(click)': 'tabs.select(value())',
  },
})
export class TabsTrigger {
  protected readonly tabs = inject(Tabs);
  readonly value = input.required<string>();
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly active = computed(() => this.tabs.value() === this.value());
  protected readonly classes = computed(() =>
    cn(
      'inline-flex items-center justify-center whitespace-nowrap rounded-md px-3 py-1 text-sm font-medium ring-offset-background transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow',
      this.userClass(),
    ),
  );
}

@Component({
  selector: 'app-tabs-content',
  template: `
    @if (active()) {
      <ng-content />
    }
  `,
  host: {
    role: 'tabpanel',
    '[attr.data-state]': 'active() ? "active" : "inactive"',
    '[hidden]': '!active()',
    '[class]': 'classes()',
  },
})
export class TabsContent {
  private readonly tabs = inject(Tabs);
  readonly value = input.required<string>();
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly active = computed(() => this.tabs.value() === this.value());
  protected readonly classes = computed(() =>
    cn(
      'mt-2 block ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
      this.userClass(),
    ),
  );
}

export const TABS = [Tabs, TabsList, TabsTrigger, TabsContent] as const;

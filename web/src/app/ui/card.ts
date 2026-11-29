import { Directive, computed, input } from '@angular/core';
import { cn } from '../lib/utils';

/**
 * shadcn Card as attribute directives on plain elements, so the markup stays semantic:
 *   <div appCard><div appCardHeader><h3 appCardTitle>…</h3></div><div appCardContent>…</div></div>
 * Each directive merges its base classes with whatever `class` the template adds.
 */
@Directive({ selector: '[appCard]', host: { '[class]': 'classes()' } })
export class Card {
  readonly userClass = input<string>('', { alias: 'class' });
  // `ui-card` carries no style of its own: it is what the student area's hover glow hooks onto.
  protected readonly classes = computed(() => cn('ui-card rounded-xl border bg-card text-card-foreground shadow', this.userClass()));
}

@Directive({ selector: '[appCardHeader]', host: { '[class]': 'classes()' } })
export class CardHeader {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('flex flex-col space-y-1.5 p-6', this.userClass()));
}

@Directive({ selector: '[appCardTitle]', host: { '[class]': 'classes()' } })
export class CardTitle {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('font-semibold leading-none tracking-tight', this.userClass()));
}

@Directive({ selector: '[appCardDescription]', host: { '[class]': 'classes()' } })
export class CardDescription {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('text-sm text-muted-foreground', this.userClass()));
}

@Directive({ selector: '[appCardContent]', host: { '[class]': 'classes()' } })
export class CardContent {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('p-6 pt-0', this.userClass()));
}

@Directive({ selector: '[appCardFooter]', host: { '[class]': 'classes()' } })
export class CardFooter {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('flex items-center p-6 pt-0', this.userClass()));
}

export const CARD = [Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter] as const;

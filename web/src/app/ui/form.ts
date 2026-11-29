import { Directive, computed, input } from '@angular/core';
import { cn } from '../lib/utils';

/** `<div appFormItem>` — the spacing wrapper shadcn's FormItem gave every field. */
@Directive({ selector: '[appFormItem]', host: { '[class]': 'classes()' } })
export class FormItem {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('space-y-2', this.userClass()));
}

/** `<p appFormMessage>{{ error }}</p>` — the red validation line under a field. */
@Directive({ selector: '[appFormMessage]', host: { '[class]': 'classes()' } })
export class FormMessage {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('text-[0.8rem] font-medium text-destructive', this.userClass()));
}

/** `<p appFormDescription>` — helper text under a field. */
@Directive({ selector: '[appFormDescription]', host: { '[class]': 'classes()' } })
export class FormDescription {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('text-[0.8rem] text-muted-foreground', this.userClass()));
}

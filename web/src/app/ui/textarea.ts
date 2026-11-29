import { Directive, computed, input } from '@angular/core';
import { cn } from '../lib/utils';

/** `<textarea appTextarea>`. */
@Directive({
  selector: 'textarea[appTextarea]',
  host: { '[class]': 'classes()' },
})
export class Textarea {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn(
      'flex min-h-[60px] w-full rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
      this.userClass(),
    ),
  );
}

import { Component, computed, input } from '@angular/core';
import { cn } from '@lib/utils';

/**
 * Port of the `Avatar` helper in ClassDetailPage.tsx.
 *
 * React built its size class by interpolation (`w-${size}`), which Tailwind cannot see at
 * build time — those classes only rendered because something else in the bundle happened to
 * emit them. Here the two sizes it is actually called with are written out literally.
 */
@Component({
  selector: 'app-class-avatar',
  template: `
    @if (url()) {
      <img [src]="url()" [class]="imageClasses()" alt="" />
    } @else {
      <div [class]="fallbackClasses()">{{ initials() }}</div>
    }
  `,
})
export class ClassAvatar {
  readonly name = input<string | null>(null);
  readonly url = input<string | null>(null);
  /** 8 for table rows, 10 for the podium — the only two React used. */
  readonly size = input<8 | 10>(8);

  private readonly sizeClass = computed(() => (this.size() === 10 ? 'w-10 h-10' : 'w-8 h-8'));

  protected readonly imageClasses = computed(() =>
    cn('rounded-full object-cover shrink-0', this.sizeClass()),
  );

  protected readonly fallbackClasses = computed(() =>
    cn(
      'rounded-full bg-brand-100 flex items-center justify-center text-brand-800 font-bold shrink-0 text-xs',
      this.sizeClass(),
    ),
  );

  protected readonly initials = computed(
    () =>
      this.name()
        ?.split(' ')
        .map((n) => n[0])
        .join('')
        .slice(0, 2)
        .toUpperCase() || '?',
  );
}

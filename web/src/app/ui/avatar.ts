import { Component, computed, effect, input, signal } from '@angular/core';
import { cn } from '../lib/utils';

/**
 * `<app-avatar [src]="user.avatar_url" alt="" class="h-10 w-10">S</app-avatar>`
 * Renders the image when it loads and the projected fallback otherwise, like Radix Avatar.
 */
@Component({
  selector: 'app-avatar',
  template: `
    @if (src() && !failed()) {
      <img class="aspect-square h-full w-full" [src]="src()" [alt]="alt()" (error)="failed.set(true)" />
    } @else {
      <span [class]="fallbackClasses()"><ng-content /></span>
    }
  `,
  host: { '[class]': 'classes()' },
})
export class Avatar {
  readonly src = input<string | null | undefined>(null);
  readonly alt = input<string>('');
  readonly userClass = input<string>('', { alias: 'class' });
  readonly fallbackClass = input<string>('');
  protected readonly failed = signal(false);
  protected readonly classes = computed(() =>
    cn('relative flex h-10 w-10 shrink-0 overflow-hidden rounded-full', this.userClass()),
  );
  protected readonly fallbackClasses = computed(() =>
    cn('flex h-full w-full items-center justify-center rounded-full bg-muted', this.fallbackClass()),
  );

  constructor() {
    // A new src deserves a new attempt.
    effect(() => {
      this.src();
      this.failed.set(false);
    });
  }
}

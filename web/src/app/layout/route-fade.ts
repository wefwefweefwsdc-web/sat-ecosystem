import { DestroyRef, Directive, ElementRef, inject } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';

/**
 * React re-mounted the page wrapper on every path change (`key={location.pathname}`) so the
 * `animate-fade-in` keyframes replayed. Angular keeps the wrapper, so the class is removed
 * and re-added after each navigation to restart the animation.
 */
@Directive({
  selector: '[appRouteFade]',
  host: { class: 'animate-fade-in' },
})
export class RouteFade {
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    const sub = inject(Router)
      .events.pipe(filter((e) => e instanceof NavigationEnd))
      .subscribe(() => {
        const node = this.el.nativeElement;
        node.classList.remove('animate-fade-in');
        void node.offsetWidth; // force a reflow so the browser sees the class as new
        node.classList.add('animate-fade-in');
      });
    inject(DestroyRef).onDestroy(() => sub.unsubscribe());
  }
}

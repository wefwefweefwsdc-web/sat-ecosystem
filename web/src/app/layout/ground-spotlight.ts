import { DestroyRef, Directive, ElementRef, afterNextRender, inject } from '@angular/core';

/** The cards that light their border under the pointer. Styled in styles.css. */
const GLOW_CARDS = '.ui-card, .card-premium';

/**
 * The pointer half of the student area's background: it moves the spotlight over the dot grid
 * (`.ground-dots`, the first child of the host) and the glow around whichever card is under the
 * pointer, by writing CSS variables. Nothing here goes through change detection.
 *
 * Only for a mouse or trackpad: on a touch screen the grid stays still and no listener is added.
 * Off under prefers-reduced-motion too.
 */
@Directive({ selector: '[appGroundSpotlight]' })
export class GroundSpotlight {
  constructor() {
    const host: HTMLElement = inject(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);

    afterNextRender(() => {
      const fine = matchMedia('(hover: hover) and (pointer: fine)');
      const still = matchMedia('(prefers-reduced-motion: reduce)');
      if (!fine.matches || still.matches) return;

      const dots = host.querySelector<HTMLElement>('.ground-dots');
      let x = 0;
      let y = 0;
      let target: EventTarget | null = null;
      let queued = 0;

      const paint = () => {
        queued = 0;
        if (dots) {
          dots.style.setProperty('--mx', `${x}px`);
          dots.style.setProperty('--my', `${y}px`);
        }
        const card = target instanceof Element ? target.closest<HTMLElement>(GLOW_CARDS) : null;
        if (card && host.contains(card)) {
          const rect = card.getBoundingClientRect();
          card.style.setProperty('--gx', `${x - rect.left}px`);
          card.style.setProperty('--gy', `${y - rect.top}px`);
        }
      };

      const move = (event: PointerEvent) => {
        if (event.pointerType === 'touch') return;
        x = event.clientX;
        y = event.clientY;
        target = event.target;
        dots?.classList.add('ground-lit');
        if (!queued) queued = requestAnimationFrame(paint);
      };
      const leave = () => dots?.classList.remove('ground-lit');

      document.addEventListener('pointermove', move, { passive: true });
      document.documentElement.addEventListener('pointerleave', leave);
      destroyRef.onDestroy(() => {
        cancelAnimationFrame(queued);
        document.removeEventListener('pointermove', move);
        document.documentElement.removeEventListener('pointerleave', leave);
      });
    });
  }
}

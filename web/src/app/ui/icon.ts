import { Directive, ElementRef, Renderer2, effect, inject, input } from '@angular/core';
import type { IconNode } from 'lucide';

/** lucide's own <svg> defaults (the package stopped exporting them in 1.x). */
const SVG_ATTRIBUTES: Record<string, string> = {
  width: '24',
  height: '24',
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '2',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
};

/**
 * Lucide icons without a wrapper package:
 *
 *   import { Bell } from 'lucide';
 *   <svg [appIcon]="Bell" class="h-4 w-4"></svg>
 *
 * The `lucide` core package ships every icon as plain data (a list of
 * `[tagName, attributes]` pairs). This directive stamps lucide's default <svg> attributes
 * (24x24 viewBox, `stroke="currentColor"`, 2px round strokes) onto the host and builds the
 * children, so the DOM is the same <svg> lucide-react renders — the Tailwind classes
 * (`h-4 w-4`, `text-primary`, `animate-spin`) land on the svg itself, exactly as before.
 */
@Directive({ selector: '[appIcon]' })
export class Icon {
  readonly icon = input.required<IconNode>({ alias: 'appIcon' });

  constructor() {
    const svg = inject<ElementRef<SVGSVGElement>>(ElementRef).nativeElement;
    const renderer = inject(Renderer2);
    for (const [name, value] of Object.entries(SVG_ATTRIBUTES)) {
      renderer.setAttribute(svg, name, value);
    }
    effect(() => {
      const node = this.icon();
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      for (const [tag, attrs] of node) {
        const child = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [name, value] of Object.entries(attrs)) child.setAttribute(name, String(value));
        svg.appendChild(child);
      }
    });
  }
}

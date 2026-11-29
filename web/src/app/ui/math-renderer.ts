import { Component, computed, inject, input } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { parseMathExpressions, renderMathToHtml } from '@core/latex/latex';

/** A literal run of text, or one rendered expression. */
type Chunk = { text: string; html?: undefined } | { text?: undefined; html: SafeHtml };

/**
 * Port of frontend/src/components/ui/MathRenderer.tsx — short text with inline math:
 * an answer option, a table cell, a grid-in response.
 *
 *   <app-math [text]="option.text" class="text-sm" />
 *
 * Two things beyond plain KaTeX: `$600` stays a price (see `isMathExpression`), and text
 * with no `$` at all but a bare fraction — "1/29", "-3/4" — is promoted to `\frac`, because
 * grid-in answers are stored that way.
 *
 * Literal parts are bound as text and never as HTML, so the only markup on the page is
 * KaTeX's own output — which is why this component needs no DOMPurify while RichContent,
 * which renders stored HTML, does. Angular's sanitizer has to be bypassed all the same: it
 * drops `style` attributes and MathML, and KaTeX positions every glyph with both.
 */
@Component({
  selector: 'app-math',
  template: `
    @for (chunk of chunks(); track $index) {
      @if (chunk.html) {
        <span [innerHTML]="chunk.html"></span>
      } @else {
        <span>{{ chunk.text }}</span>
      }
    }
  `,
  host: { '[class]': 'userClass()' },
})
export class MathRenderer {
  private readonly sanitizer = inject(DomSanitizer);

  readonly text = input<string | null | undefined>('');
  readonly userClass = input<string>('', { alias: 'class' });

  protected readonly chunks = computed<Chunk[]>(() => {
    const text = this.text();
    if (!text) return [];
    // No delimiters anywhere but a fraction in the middle: wrap the fractions themselves.
    const prepared = text.includes('$') ? text : text.replace(/(-?\d+)\/(\d+)/g, '$\\frac{$1}{$2}$');
    const parts = parseMathExpressions(prepared);
    if (!parts.length) return [{ text }];
    return parts.map((part) =>
      typeof part === 'string'
        ? { text: part }
        : { html: this.sanitizer.bypassSecurityTrustHtml(renderMathToHtml(part.math, part.display)) },
    );
  });
}

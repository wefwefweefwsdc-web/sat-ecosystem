import { Component, computed, inject, input } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import DOMPurify from 'dompurify';
import { pipeTablesToHtml, processLatexInText } from '@core/latex/latex';
import { cn } from '../lib/utils';

/** KaTeX's own markup, which Angular's sanitizer does not know and would strip. */
const MATHML_TAGS = [
  'math',
  'semantics',
  'mrow',
  'mo',
  'mi',
  'mn',
  'msup',
  'msub',
  'mfrac',
  'msqrt',
  'mroot',
  'mtext',
  'annotation',
];

/**
 * The whole RichContent pipeline as a plain string: repaired, math rendered by KaTeX,
 * sanitised by DOMPurify. For HTML built outside a template — a print popup, say — which
 * still needs the KaTeX stylesheet on the page it lands in.
 */
export function renderRichHtml(content: string | null | undefined): string {
  if (!content) return '';

  let processed = content;

  // Repair control characters from corrupted JSON LaTeX: a `\f` that went through
  // JSON.parse came back as a form feed, so `\frac` arrives as form-feed + "rac". Each
  // control character still says which letter it swallowed, so restore `\X` + the letter.
  processed = processed.replace(/\x0C([a-zA-Z])/g, (_, c: string) => '\\f' + c); // \frac, \forall
  processed = processed.replace(/\x0D([a-zA-Z])/g, (_, c: string) => '\\r' + c); // \right, \rangle
  processed = processed.replace(/\x08([a-zA-Z])/g, (_, c: string) => '\\b' + c); // \beta, \bar
  processed = processed.replace(/\x09([a-zA-Z])/g, (_, c: string) => '\\t' + c); // \times, \theta

  // An odd number of `$` means one delimiter is missing — Gemini writes "$\frac{5m}{4}"
  // with no closing `$`. Close whichever end is open.
  const dollarCount = (processed.match(/\$/g) ?? []).length;
  if (dollarCount % 2 !== 0) {
    if (processed.startsWith('$') && !processed.endsWith('$')) processed = processed + '$';
    else if (!processed.startsWith('$') && processed.endsWith('$')) processed = '$' + processed;
  }

  // All LaTeX and no delimiters at all: wrap the whole thing.
  if (dollarCount === 0 && /\\[a-zA-Z]+/.test(processed) && !/\\\(|\\\[/.test(processed)) {
    processed = '$' + processed + '$';
  }

  // Tables first: the cells still hold LaTeX when they come out.
  processed = pipeTablesToHtml(processed);

  processed = processLatexInText(processed);

  return DOMPurify.sanitize(processed, {
    ADD_TAGS: MATHML_TAGS,
    ADD_ATTR: ['xmlns', 'encoding', 'style'],
  });
}

/**
 * Port of frontend/src/components/ui/RichContent.tsx — stored markup with math in it:
 * a passage, a question, an explanation, a lesson body.
 *
 *   <app-rich-content [content]="question.question_text" class="exam-question-text" />
 *   <app-rich-content [content]="opt.text" class="text-sm" [inline]="true" />
 *
 * The React component imported `katex/dist/katex.min.css` itself; here that stylesheet is
 * listed in web/angular.json, and the `.rich-content` rules live in src/styles.css.
 *
 * Unlike MathRenderer, this one renders *stored HTML* — TipTap output, OCR output, text a
 * question author typed. So the string is repaired, rendered, and then run through DOMPurify
 * before it is trusted. Angular's own sanitizer cannot be used in its place: it drops the
 * `style` attributes and the MathML that KaTeX lays every glyph out with, which is why the
 * result is handed over as SafeHtml — sanitised, but by DOMPurify's rules and not Angular's.
 */
@Component({
  selector: 'app-rich-content',
  template: `
    @if (inline()) {
      <span [class]="classes()" [innerHTML]="html()"></span>
    } @else {
      <div [class]="classes()" [innerHTML]="html()"></div>
    }
  `,
  // The host is a passthrough so the span/div below sits in the parent's layout directly,
  // exactly where React put it.
  host: { class: 'contents' },
})
export class RichContent {
  private readonly sanitizer = inject(DomSanitizer);

  readonly content = input<string | null | undefined>('');
  readonly userClass = input<string>('', { alias: 'class' });
  readonly inline = input<boolean>(false);

  protected readonly classes = computed(() => cn('rich-content', this.userClass()));

  protected readonly html = computed<SafeHtml>(() =>
    this.sanitizer.bypassSecurityTrustHtml(renderRichHtml(this.content())),
  );
}

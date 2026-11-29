import { Component, computed, inject, input } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import DOMPurify from 'dompurify';
import { pipeTablesToHtml, processLatexInText } from '@core/latex/latex';
import { cn } from '../lib/utils';

/**
 * Port of frontend/src/components/ui/QuestionContent.tsx — the reading surface for a
 * question, its passage, its options and its explanation:
 *
 *   <app-question-content [content]="q.question_text" variant="question" size="lg" />
 *
 * RichContent repairs broken LaTeX before it renders (OCR and Gemini output need it); this
 * one renders what a question author stored, untouched apart from the math and pipe tables
 * (the React component left those as pipes). The `.question-content*` rules live in
 * src/styles.css.
 */

const VARIANT_CLASSES = {
  default: '',
  passage: 'question-content-passage',
  question: 'question-content-question',
  option: 'question-content-option',
  explanation: 'question-content-explanation',
} as const;

const SIZE_CLASSES = {
  sm: 'text-sm',
  md: 'text-base',
  lg: 'text-lg',
} as const;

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

@Component({
  selector: 'app-question-content',
  template: `<div [class]="classes()" [innerHTML]="html()"></div>`,
  host: { class: 'contents' },
})
export class QuestionContent {
  private readonly sanitizer = inject(DomSanitizer);

  readonly content = input<string | null | undefined>('');
  readonly userClass = input<string>('', { alias: 'class' });
  readonly variant = input<keyof typeof VARIANT_CLASSES>('default');
  readonly size = input<keyof typeof SIZE_CLASSES>('md');

  protected readonly classes = computed(() =>
    cn(
      'question-content',
      VARIANT_CLASSES[this.variant()],
      SIZE_CLASSES[this.size()],
      this.userClass(),
    ),
  );

  protected readonly html = computed<SafeHtml>(() => {
    const content = this.content();
    if (!content) return '';
    // DOMPurify rather than Angular's sanitizer: the latter drops the `style` attributes
    // and the MathML that KaTeX lays every glyph out with. Pipe tables become tables here
    // too, so a question reviewed after the exam shows the table the exam showed.
    return this.sanitizer.bypassSecurityTrustHtml(
      DOMPurify.sanitize(processLatexInText(pipeTablesToHtml(content)), {
        ADD_TAGS: MATHML_TAGS,
        ADD_ATTR: ['xmlns', 'encoding', 'style'],
      }),
    );
  });
}

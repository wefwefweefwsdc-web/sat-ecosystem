import { Component, computed, effect, input, signal } from '@angular/core';
import { ImageOff } from 'lucide';
import { Icon } from './icon';
import { cn } from '../lib/utils';

/**
 * Port of frontend/src/components/ui/SafeImage.tsx. Question and option images come from
 * S3 and from OCR imports, and some of them 404; a broken image icon in the middle of an
 * exam looks like a bug, so a missing one becomes a labelled dashed placeholder instead.
 *
 *   <app-safe-image [src]="url" [alt]="question.question_image_alt"
 *                   class="max-h-64 max-w-full object-contain rounded-lg border mb-4"
 *                   fallbackClass="h-32 w-full mb-4" />
 *
 * `fallbackClass` is what the placeholder is sized with when the image's own classes would
 * not give it a size (an `<img>` gets its height from the file; an empty box does not).
 * Falls back to `class` when it is not given, as the React component did.
 */
@Component({
  selector: 'app-safe-image',
  imports: [Icon],
  template: `
    @if (src() && !broken()) {
      <img
        [src]="src()"
        [alt]="alt()"
        [class]="userClass()"
        [style]="style()"
        (error)="broken.set(true)"
      />
    } @else {
      <div [class]="fallbackClasses()" [style]="style()">
        <svg [appIcon]="ImageOff" class="w-5 h-5"></svg>
        <span class="text-[10px]">Image missing</span>
      </div>
    }
  `,
  // The host is a passthrough: the image sits in the parent's layout itself, as in React.
  host: { class: 'contents' },
})
export class SafeImage {
  readonly src = input<string | null | undefined>(null);
  readonly alt = input<string>('');
  readonly userClass = input<string>('', { alias: 'class' });
  readonly fallbackClass = input<string | null>(null);
  readonly style = input<Record<string, string | number> | string | null>(null);

  protected readonly ImageOff = ImageOff;
  protected readonly broken = signal(false);

  protected readonly fallbackClasses = computed(() =>
    cn(
      'flex flex-col items-center justify-center gap-1 bg-muted/50 border border-dashed border-muted-foreground/30 rounded-lg text-muted-foreground/60',
      this.fallbackClass() ?? this.userClass(),
    ),
  );

  constructor() {
    // A new src deserves a new attempt.
    effect(() => {
      this.src();
      this.broken.set(false);
    });
  }
}

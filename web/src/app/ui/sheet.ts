import { Component, Directive, computed, input } from '@angular/core';
import { A11yModule } from '@angular/cdk/a11y';
import { cva, type VariantProps } from 'class-variance-authority';
import { X } from 'lucide';
import { Icon } from './icon';
import { cn } from '../lib/utils';
import { ModalBase } from './modal-base';

const sheetVariants = cva(
  'fixed z-50 gap-4 bg-background p-6 shadow-lg transition ease-in-out data-[state=open]:animate-in data-[state=open]:duration-500',
  {
    variants: {
      side: {
        top: 'inset-x-0 top-0 border-b data-[state=open]:slide-in-from-top',
        bottom: 'inset-x-0 bottom-0 border-t data-[state=open]:slide-in-from-bottom',
        left: 'inset-y-0 left-0 h-full w-3/4 border-r data-[state=open]:slide-in-from-left sm:max-w-sm',
        right: 'inset-y-0 right-0 h-full w-3/4 border-l data-[state=open]:slide-in-from-right sm:max-w-sm',
      },
    },
    defaultVariants: { side: 'right' },
  },
);

export type SheetSide = NonNullable<VariantProps<typeof sheetVariants>['side']>;

/** A Dialog that slides in from one edge: `<app-sheet [(open)]="menuOpen" side="left">`. */
@Component({
  selector: 'app-sheet',
  imports: [A11yModule, Icon],
  providers: [{ provide: ModalBase, useExisting: Sheet }],
  template: `
    <ng-template #tpl>
      <div
        data-state="open"
        class="fixed inset-0 z-50 bg-black/80 data-[state=open]:animate-in data-[state=open]:fade-in-0"
        (click)="onBackdropClick()"
      ></div>
      <div role="dialog" aria-modal="true" data-state="open" cdkTrapFocus cdkTrapFocusAutoCapture [class]="contentClasses()">
        <ng-content />
        <button
          type="button"
          class="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none"
          (click)="close()"
        >
          <svg [appIcon]="X" class="h-4 w-4"></svg>
          <span class="sr-only">Close</span>
        </button>
      </div>
    </ng-template>
  `,
})
export class Sheet extends ModalBase {
  readonly side = input<SheetSide>('right');
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly X = X;
  protected readonly contentClasses = computed(() => cn(sheetVariants({ side: this.side() }), this.userClass()));
}

@Directive({ selector: '[appSheetHeader]', host: { '[class]': 'classes()' } })
export class SheetHeader {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('flex flex-col space-y-2 text-center sm:text-left', this.userClass()));
}

@Directive({ selector: '[appSheetFooter]', host: { '[class]': 'classes()' } })
export class SheetFooter {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn('flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2', this.userClass()),
  );
}

@Directive({ selector: '[appSheetTitle]', host: { '[class]': 'classes()' } })
export class SheetTitle {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('text-lg font-semibold text-foreground', this.userClass()));
}

@Directive({ selector: '[appSheetDescription]', host: { '[class]': 'classes()' } })
export class SheetDescription {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('text-sm text-muted-foreground', this.userClass()));
}

export const SHEET = [Sheet, SheetHeader, SheetFooter, SheetTitle, SheetDescription] as const;

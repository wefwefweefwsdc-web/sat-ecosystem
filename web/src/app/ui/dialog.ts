import { Component, Directive, computed, inject, input } from '@angular/core';
import { A11yModule } from '@angular/cdk/a11y';
import { X } from 'lucide';
import { Icon } from './icon';
import { cn } from '../lib/utils';
import { ModalBase } from './modal-base';

/**
 * <app-dialog [(open)]="helpOpen" class="sm:max-w-md">
 *   <div appDialogHeader><h2 appDialogTitle>…</h2><p appDialogDescription>…</p></div>
 *   …
 *   <div appDialogFooter><button appButton appDialogClose>Cancel</button></div>
 * </app-dialog>
 */
@Component({
  selector: 'app-dialog',
  imports: [A11yModule, Icon],
  providers: [{ provide: ModalBase, useExisting: Dialog }],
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
export class Dialog extends ModalBase {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly X = X;
  protected readonly contentClasses = computed(() =>
    cn(
      'fixed left-[50%] top-[50%] z-50 grid w-full max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 border bg-background p-6 shadow-lg duration-200 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] sm:rounded-lg',
      this.userClass(),
    ),
  );
}

@Directive({ selector: '[appDialogHeader]', host: { '[class]': 'classes()' } })
export class DialogHeader {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('flex flex-col space-y-1.5 text-center sm:text-left', this.userClass()));
}

@Directive({ selector: '[appDialogFooter]', host: { '[class]': 'classes()' } })
export class DialogFooter {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn('flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2', this.userClass()),
  );
}

@Directive({ selector: '[appDialogTitle]', host: { '[class]': 'classes()' } })
export class DialogTitle {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('text-lg font-semibold leading-none tracking-tight', this.userClass()));
}

@Directive({ selector: '[appDialogDescription]', host: { '[class]': 'classes()' } })
export class DialogDescription {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('text-sm text-muted-foreground', this.userClass()));
}

/** Any element inside the dialog content that should close it when clicked. */
@Directive({ selector: '[appDialogClose]', host: { '(click)': 'modal.close()' } })
export class DialogClose {
  protected readonly modal = inject(ModalBase);
}

export const DIALOG = [Dialog, DialogHeader, DialogFooter, DialogTitle, DialogDescription, DialogClose] as const;

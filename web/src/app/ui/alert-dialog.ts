import { Component, Directive, computed, input } from '@angular/core';
import { A11yModule } from '@angular/cdk/a11y';
import { cn } from '../lib/utils';
import { buttonVariants } from './button';
import { ModalBase } from './modal-base';

/**
 * Like Dialog but for confirmations: no X button and a click on the backdrop does not close
 * it, so the user has to choose Cancel or the action explicitly.
 */
@Component({
  selector: 'app-alert-dialog',
  imports: [A11yModule],
  providers: [{ provide: ModalBase, useExisting: AlertDialog }],
  template: `
    <ng-template #tpl>
      <div data-state="open" class="fixed inset-0 z-50 bg-black/80 data-[state=open]:animate-in data-[state=open]:fade-in-0"></div>
      <div role="alertdialog" aria-modal="true" data-state="open" cdkTrapFocus cdkTrapFocusAutoCapture [class]="contentClasses()">
        <ng-content />
      </div>
    </ng-template>
  `,
})
export class AlertDialog extends ModalBase {
  readonly userClass = input<string>('', { alias: 'class' });
  protected override closeOnBackdrop = false;
  protected readonly contentClasses = computed(() =>
    cn(
      'fixed left-[50%] top-[50%] z-50 grid w-full max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 border bg-background p-6 shadow-lg duration-200 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] sm:rounded-lg',
      this.userClass(),
    ),
  );
}

@Directive({ selector: '[appAlertDialogHeader]', host: { '[class]': 'classes()' } })
export class AlertDialogHeader {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('flex flex-col space-y-2 text-center sm:text-left', this.userClass()));
}

@Directive({ selector: '[appAlertDialogFooter]', host: { '[class]': 'classes()' } })
export class AlertDialogFooter {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() =>
    cn('flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2', this.userClass()),
  );
}

@Directive({ selector: '[appAlertDialogTitle]', host: { '[class]': 'classes()' } })
export class AlertDialogTitle {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('text-lg font-semibold', this.userClass()));
}

@Directive({ selector: '[appAlertDialogDescription]', host: { '[class]': 'classes()' } })
export class AlertDialogDescription {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn('text-sm text-muted-foreground', this.userClass()));
}

/** The confirming button: default button styling. */
@Directive({ selector: 'button[appAlertDialogAction]', host: { '[class]': 'classes()' } })
export class AlertDialogAction {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn(buttonVariants(), this.userClass()));
}

/** The cancel button: outline styling, stacked below the action on phones. */
@Directive({ selector: 'button[appAlertDialogCancel]', host: { '[class]': 'classes()' } })
export class AlertDialogCancel {
  readonly userClass = input<string>('', { alias: 'class' });
  protected readonly classes = computed(() => cn(buttonVariants({ variant: 'outline' }), 'mt-2 sm:mt-0', this.userClass()));
}

export const ALERT_DIALOG = [
  AlertDialog,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
] as const;

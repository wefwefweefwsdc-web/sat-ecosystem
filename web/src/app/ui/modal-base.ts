import { DestroyRef, Directive, Injector, TemplateRef, ViewContainerRef, effect, inject, input, model, viewChild } from '@angular/core';
import { OverlayRef, createBlockScrollStrategy, createGlobalPositionStrategy, createOverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';

/**
 * Shared machinery for Dialog, AlertDialog and Sheet.
 *
 * `open` is a two-way model (`[(open)]="helpOpen"`). Whenever it flips to true the
 * component's `#tpl` template is rendered into a CDK overlay (a portal into the
 * `.cdk-overlay-container` at the end of <body>, above everything else); flipping it back
 * tears the overlay down. Escape closes (unless `closeOnEscape` is off); page scrolling is
 * blocked while open.
 *
 * Radix keeps the DOM around to play an exit animation; here the content is simply removed,
 * so only the enter animation runs.
 */
@Directive()
export abstract class ModalBase {
  readonly open = model(false);
  protected readonly tpl = viewChild<TemplateRef<unknown>>('tpl');
  private readonly injector = inject(Injector);
  private readonly vcr = inject(ViewContainerRef);
  private ref: OverlayRef | null = null;
  /** Whether a click on the dimmed backdrop closes the modal (true for Dialog/Sheet, false for AlertDialog). */
  protected closeOnBackdrop = true;
  /**
   * Whether Escape closes it. Off only for a modal that must be acknowledged with its own button —
   * one showing a password that is never shown again, say. Binding `open` one way does not do
   * that: `close()` flips this component's own model, whatever the parent still holds.
   */
  readonly closeOnEscape = input(true);

  constructor() {
    effect(() => {
      const tpl = this.tpl();
      if (this.open() && tpl) this.attach(tpl);
      else this.detach();
    });
    inject(DestroyRef).onDestroy(() => this.detach());
  }

  close(): void {
    this.open.set(false);
  }

  protected onBackdropClick(): void {
    if (this.closeOnBackdrop) this.close();
  }

  private attach(tpl: TemplateRef<unknown>): void {
    if (this.ref) return;
    this.ref = createOverlayRef(this.injector, {
      positionStrategy: createGlobalPositionStrategy(this.injector),
      scrollStrategy: createBlockScrollStrategy(this.injector),
      hasBackdrop: false,
    });
    this.ref.attach(new TemplatePortal(tpl, this.vcr));
    this.ref.keydownEvents().subscribe((event) => {
      if (event.key === 'Escape' && this.closeOnEscape()) this.close();
    });
  }

  private detach(): void {
    if (!this.ref) return;
    this.ref.dispose();
    this.ref = null;
  }
}

import { Component, DestroyRef, Directive, ElementRef, Injector, inject, input } from '@angular/core';
import {
  type ConnectedPosition,
  OverlayRef,
  createFlexibleConnectedPositionStrategy,
  createOverlayRef,
  createRepositionScrollStrategy,
} from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';

export type TooltipSide = 'top' | 'right' | 'bottom' | 'left';

@Component({
  selector: 'app-tooltip-content',
  template: `{{ text }}`,
  host: {
    role: 'tooltip',
    'data-state': 'delayed-open',
    class: 'z-50 block overflow-hidden rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground animate-in fade-in-0 zoom-in-95',
  },
})
export class TooltipContent {
  text = '';
}

function positionsFor(side: TooltipSide, offset: number): ConnectedPosition[] {
  const map: Record<TooltipSide, ConnectedPosition> = {
    top: { originX: 'center', originY: 'top', overlayX: 'center', overlayY: 'bottom', offsetY: -offset },
    bottom: { originX: 'center', originY: 'bottom', overlayX: 'center', overlayY: 'top', offsetY: offset },
    left: { originX: 'start', originY: 'center', overlayX: 'end', overlayY: 'center', offsetX: -offset },
    right: { originX: 'end', originY: 'center', overlayX: 'start', overlayY: 'center', offsetX: offset },
  };
  const opposite: Record<TooltipSide, TooltipSide> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
  return [map[side], map[opposite[side]]];
}

/**
 * `<button appTooltip="Dashboard" tooltipSide="right">`. Shows on hover and keyboard focus
 * with no delay (the layouts used TooltipProvider delayDuration={0}).
 */
@Directive({
  selector: '[appTooltip]',
  host: {
    '(mouseenter)': 'show()',
    '(mouseleave)': 'hide()',
    '(focus)': 'show()',
    '(blur)': 'hide()',
  },
})
export class Tooltip {
  readonly text = input.required<string>({ alias: 'appTooltip' });
  readonly side = input<TooltipSide>('top', { alias: 'tooltipSide' });
  readonly sideOffset = input<number>(4, { alias: 'tooltipOffset' });
  readonly disabled = input<boolean>(false, { alias: 'tooltipDisabled' });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private ref: OverlayRef | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.hide());
  }

  show(): void {
    if (this.ref || this.disabled() || !this.text()) return;
    const positionStrategy = createFlexibleConnectedPositionStrategy(this.injector, this.host)
      .withPositions(positionsFor(this.side(), this.sideOffset()))
      .withFlexibleDimensions(false)
      .withPush(false);
    this.ref = createOverlayRef(this.injector, {
      positionStrategy,
      scrollStrategy: createRepositionScrollStrategy(this.injector),
      hasBackdrop: false,
    });
    const content = this.ref.attach(new ComponentPortal(TooltipContent));
    content.instance.text = this.text();
    content.changeDetectorRef.detectChanges();
  }

  hide(): void {
    this.ref?.dispose();
    this.ref = null;
  }
}

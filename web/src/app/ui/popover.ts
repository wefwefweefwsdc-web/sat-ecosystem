import { Component, Directive, ElementRef, computed, input, model, viewChild } from '@angular/core';
import { CdkConnectedOverlay } from '@angular/cdk/overlay';
import { cn } from '../lib/utils';
import { type FloatAlign, type FloatSide, floatPositions } from './positions';

/**
 * <app-popover align="center">
 *   <button appPopoverTrigger appButton variant="outline">Open</button>
 *   …panel content…
 * </app-popover>
 */
@Component({
  selector: 'app-popover',
  imports: [CdkConnectedOverlay],
  template: `
    <span #origin class="inline-flex" (click)="toggle()">
      <ng-content select="[appPopoverTrigger]" />
    </span>
    <ng-template
      cdkConnectedOverlay
      [cdkConnectedOverlayOrigin]="origin"
      [cdkConnectedOverlayOpen]="open()"
      [cdkConnectedOverlayPositions]="positions()"
      [cdkConnectedOverlayHasBackdrop]="false"
      (overlayOutsideClick)="onOutsideClick($event)"
      (overlayKeydown)="onKeydown($event)"
      (detach)="open.set(false)"
    >
      <div role="dialog" data-state="open" [class]="contentClasses()">
        <ng-content />
      </div>
    </ng-template>
  `,
  host: { class: 'inline-flex' },
})
export class Popover {
  readonly open = model(false);
  readonly align = input<FloatAlign>('center');
  readonly side = input<FloatSide>('bottom');
  readonly sideOffset = input<number>(4);
  /** Classes for the floating panel (React's PopoverContent className); see DropdownMenu. */
  readonly contentClass = input<string>('');
  private readonly origin = viewChild.required<ElementRef<HTMLElement>>('origin');

  protected readonly positions = computed(() => floatPositions(this.side(), this.align(), this.sideOffset()));
  protected readonly contentClasses = computed(() =>
    cn(
      'z-50 w-72 rounded-md border bg-popover p-4 text-popover-foreground shadow-md outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
      this.contentClass(),
    ),
  );

  toggle(): void {
    this.open.update((v) => !v);
  }

  close(): void {
    this.open.set(false);
  }

  protected onOutsideClick(event: MouseEvent): void {
    if (this.origin().nativeElement.contains(event.target as Node)) return;
    this.close();
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') this.close();
  }
}

@Directive({ selector: '[appPopoverTrigger]' })
export class PopoverTrigger {}

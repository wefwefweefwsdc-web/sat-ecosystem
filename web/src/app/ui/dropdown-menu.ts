import { Component, Directive, ElementRef, computed, inject, input, model, viewChild } from '@angular/core';
import { CdkConnectedOverlay } from '@angular/cdk/overlay';
import { cn } from '../lib/utils';
import { type FloatAlign, type FloatSide, floatPositions } from './positions';

/**
 * <app-dropdown-menu align="end" contentClass="w-56">
 *   <button appDropdownTrigger appButton variant="ghost">…</button>
 *   <div appDropdownMenuLabel>…</div>
 *   <app-dropdown-menu-separator />
 *   <a appDropdownMenuItem routerLink="/profile">Profile</a>
 * </app-dropdown-menu>
 *
 * Built on CdkConnectedOverlay: the panel is rendered in the overlay container, positioned
 * against the trigger, and closed on outside click, Escape, or item selection.
 */
@Component({
  selector: 'app-dropdown-menu',
  imports: [CdkConnectedOverlay],
  template: `
    <span #origin class="inline-flex" (click)="toggle()">
      <ng-content select="[appDropdownTrigger]" />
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
      <div role="menu" data-state="open" [class]="contentClasses()">
        <ng-content />
      </div>
    </ng-template>
  `,
  host: { class: 'inline-flex' },
})
export class DropdownMenu {
  readonly open = model(false);
  readonly align = input<FloatAlign>('start');
  readonly side = input<FloatSide>('bottom');
  readonly sideOffset = input<number>(4);
  /** Classes for the floating panel (React's DropdownMenuContent className). Not aliased to
   * `class` on purpose: Angular also paints a static `class` attribute onto the host, and a
   * `w-56` there would widen the trigger wrapper. */
  readonly contentClass = input<string>('');
  private readonly origin = viewChild.required<ElementRef<HTMLElement>>('origin');

  protected readonly positions = computed(() => floatPositions(this.side(), this.align(), this.sideOffset()));
  protected readonly contentClasses = computed(() =>
    cn(
      'z-50 max-h-[80vh] min-w-[8rem] overflow-y-auto overflow-x-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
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
    // The trigger's own click handler toggles; do not double-handle it.
    if (this.origin().nativeElement.contains(event.target as Node)) return;
    this.close();
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') this.close();
  }
}

/** Marks the projected trigger element. Carries no behaviour of its own. */
@Directive({ selector: '[appDropdownTrigger]' })
export class DropdownTrigger {}

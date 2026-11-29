import type { ConnectedPosition } from '@angular/cdk/overlay';

export type FloatAlign = 'start' | 'center' | 'end';
export type FloatSide = 'top' | 'bottom';

/** Where a floating panel goes relative to its trigger, plus the flipped fallback CDK tries when it would overflow. */
export function floatPositions(side: FloatSide, align: FloatAlign, offset: number): ConnectedPosition[] {
  const x = align;
  const below: ConnectedPosition = { originX: x, originY: 'bottom', overlayX: x, overlayY: 'top', offsetY: offset };
  const above: ConnectedPosition = { originX: x, originY: 'top', overlayX: x, overlayY: 'bottom', offsetY: -offset };
  return side === 'bottom' ? [below, above] : [above, below];
}

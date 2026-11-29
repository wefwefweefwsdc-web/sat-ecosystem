/**
 * The hand-ported shadcn/ui kit. Import what a template needs from '@ui' (or '../../ui'):
 *   imports: [Button, ...CARD, ...DIALOG]
 */
export * from './icon';
export * from './button';
export * from './badge';
export * from './card';
export * from './input';
export * from './textarea';
export * from './label';
export * from './separator';
export * from './progress';
export * from './avatar';
export * from './toast';
export * from './toaster';
export * from './modal-base';
export * from './dialog';
export * from './alert-dialog';
export * from './sheet';
export * from './positions';
export * from './dropdown-menu';
export * from './dropdown-menu-items';
export * from './popover';
export * from './tooltip';
export * from './tabs';
export * from './collapsible';
export * from './toggle';
export * from './checkbox';
export * from './switch';
export * from './radio-group';
export * from './select';
export * from './table';
export * from './scroll-area';
export * from './form';

// Charts: Chart.js on a canvas, standing in for Recharts.
export * from './charts';

// Content rendering: math, stored HTML, images that may 404.
export * from './math-renderer';
export * from './rich-content';
export * from './question-content';
export * from './safe-image';

// Motion: numbers that count up, a loader, a confetti burst.
export * from './count-up';
export * from './bubble-loader';
export * from './confetti';

import { DropdownMenu, DropdownTrigger } from './dropdown-menu';
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut } from './dropdown-menu-items';
import { Popover, PopoverTrigger } from './popover';
import { RadioGroup, RadioItem } from './radio-group';
import { FormDescription, FormItem, FormMessage } from './form';

export const DROPDOWN_MENU = [
  DropdownMenu,
  DropdownTrigger,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
] as const;
export const POPOVER = [Popover, PopoverTrigger] as const;
export const RADIO_GROUP = [RadioGroup, RadioItem] as const;
export const FORM = [FormItem, FormMessage, FormDescription] as const;

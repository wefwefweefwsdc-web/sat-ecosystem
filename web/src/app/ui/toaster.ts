import { Component, inject } from '@angular/core';
import { X } from 'lucide';
import { Icon } from './icon';
import { cn } from '../lib/utils';
import { ToastItem, ToastService } from './toast';

/** Rendered once in the root App; shows whatever ToastService currently holds. */
@Component({
  selector: 'app-toaster',
  imports: [Icon],
  template: `
    <!--
      z-[1100], above .cdk-overlay-container's z-index: 1000. At z-[100] every toast raised
      while any dialog, dropdown or tooltip was open rendered behind it - app-wide, and silently,
      since a toast that is never seen still dismisses itself on schedule. Most of them are
      raised by the dialog the viewer is looking at, so most of them were the ones being hidden.
    -->
    <ol
      class="fixed top-0 z-[1100] flex max-h-screen w-full flex-col-reverse p-4 sm:bottom-0 sm:right-0 sm:top-auto sm:flex-col md:max-w-[420px]"
      [class.pointer-events-none]="service.toasts().length === 0"
    >
      @for (t of service.toasts(); track t.id) {
        <li role="status" aria-live="polite" aria-atomic="true" [attr.data-state]="t.open ? 'open' : 'closed'" [class]="classesFor(t)">
          <div class="grid gap-1">
            @if (t.title) {
              <div class="text-sm font-semibold [&+div]:text-xs">{{ t.title }}</div>
            }
            @if (t.description) {
              <div class="text-sm opacity-90">{{ t.description }}</div>
            }
          </div>
          <button
            type="button"
            aria-label="Close"
            class="absolute right-1 top-1 rounded-md p-1 text-foreground/50 opacity-0 transition-opacity hover:text-foreground focus:opacity-100 focus:outline-none focus:ring-1 group-hover:opacity-100 group-[.destructive]:text-red-300 group-[.destructive]:hover:text-red-50 group-[.destructive]:focus:ring-red-400 group-[.destructive]:focus:ring-offset-red-600"
            (click)="service.dismiss(t.id)"
          >
            <svg [appIcon]="X" class="h-4 w-4"></svg>
          </button>
        </li>
      }
    </ol>
  `,
})
export class Toaster {
  protected readonly service = inject(ToastService);
  protected readonly X = X;

  protected classesFor(t: ToastItem): string {
    return cn(
      'group pointer-events-auto relative flex w-full items-center justify-between space-x-2 overflow-hidden rounded-md border p-4 pr-6 shadow-lg transition-all data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-80 data-[state=closed]:slide-out-to-right-full data-[state=open]:slide-in-from-top-full data-[state=open]:sm:slide-in-from-bottom-full',
      t.variant === 'destructive'
        ? 'destructive group border-destructive bg-destructive text-destructive-foreground'
        : 'border bg-background text-foreground',
    );
  }
}

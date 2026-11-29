import { Injectable, signal } from '@angular/core';

/**
 * Port of frontend/src/hooks/use-toast.ts + components/ui/toast.tsx + toaster.tsx.
 *
 * The React version kept a module-level array and a reducer; here the same list is one
 * signal inside a root service, and the Toaster component simply renders it. TOAST_LIMIT
 * stays at 1 (a new toast replaces the visible one) and toasts auto-close after Radix's
 * default 5 seconds.
 */
export interface ToastOptions {
  title?: string;
  description?: string;
  variant?: 'default' | 'destructive';
  /** Milliseconds before auto-dismiss; 0 keeps it open until closed by hand. */
  duration?: number;
}

export interface ToastItem extends ToastOptions {
  id: string;
  open: boolean;
}

const TOAST_LIMIT = 1;
const DEFAULT_DURATION = 5000;
const REMOVE_AFTER_CLOSE = 200;

let counter = 0;

@Injectable({ providedIn: 'root' })
export class ToastService {
  private readonly _toasts = signal<ToastItem[]>([]);
  readonly toasts = this._toasts.asReadonly();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  toast(options: ToastOptions): { id: string; dismiss: () => void } {
    const id = String(++counter);
    const item: ToastItem = { ...options, id, open: true };
    this._toasts.update((list) => [item, ...list].slice(0, TOAST_LIMIT));
    const duration = options.duration ?? DEFAULT_DURATION;
    if (duration > 0) this.timers.set(id, setTimeout(() => this.dismiss(id), duration));
    return { id, dismiss: () => this.dismiss(id) };
  }

  /** Close one toast (or all of them) with the exit animation, then drop it from the list. */
  dismiss(id?: string): void {
    const targets = this._toasts().filter((t) => id === undefined || t.id === id);
    this._toasts.update((list) => list.map((t) => (id === undefined || t.id === id ? { ...t, open: false } : t)));
    for (const t of targets) {
      clearTimeout(this.timers.get(t.id));
      this.timers.delete(t.id);
      setTimeout(() => this._toasts.update((list) => list.filter((x) => x.id !== t.id)), REMOVE_AFTER_CLOSE);
    }
  }
}

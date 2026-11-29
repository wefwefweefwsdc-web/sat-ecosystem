import { DestroyRef, Injectable, inject, signal } from '@angular/core';

/**
 * Port of frontend/src/hooks/useOnlineStatus.ts. A hook there, a root service here: the exam
 * page is the only caller today, but the browser's online/offline events are global, so one
 * pair of listeners for the whole app is enough.
 */
@Injectable({ providedIn: 'root' })
export class OnlineStatus {
  private readonly _isOnline = signal(navigator.onLine);
  readonly isOnline = this._isOnline.asReadonly();

  constructor() {
    const onOnline = () => this._isOnline.set(true);
    const onOffline = () => this._isOnline.set(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    });
  }
}

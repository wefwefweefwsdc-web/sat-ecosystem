import { DestroyRef, Injectable, effect, inject } from '@angular/core';
import { ApiClient } from '../api/api-client';
import { AuthStore } from '../auth';
@Injectable({ providedIn: 'root' })
export class ClientHeartbeat {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthStore);
  constructor() {
    effect((onCleanup) => {
      const id = this.auth.user()?.id;
      if (!id) return;
      const beat = () => {
        if (!document.hidden)
          this.api
            .post('/operations/heartbeat', { platform: 'web', version: 'web' })
            .subscribe({ error: () => {} });
      };
      beat();
      const timer = setInterval(beat, 5 * 60 * 1000);
      document.addEventListener('visibilitychange', beat);
      onCleanup(() => {
        clearInterval(timer);
        document.removeEventListener('visibilitychange', beat);
      });
    });
  }
}

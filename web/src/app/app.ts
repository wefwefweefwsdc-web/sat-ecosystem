import { inject } from '@angular/core';
import { ClientHeartbeat } from './core/telemetry/heartbeat';
import { DomlaHelper } from './features/shared/domla-helper';
import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
// Imported by file, not via the '@ui' barrel: the barrel would drag every primitive (and the CDK
// overlay machinery behind dialog/dropdown/tooltip) into the initial bundle.
import { Toaster } from './ui/toaster';

/** Root component: the router outlet plus the toast viewport (App.tsx rendered <Toaster /> the same way). */
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, Toaster, DomlaHelper],
  template: `
    <router-outlet />
    <app-toaster />
    @defer (on idle) { <app-domla-helper /> }
  `,
})
export class App { private readonly heartbeat = inject(ClientHeartbeat); }

import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '@ui';

/**
 * The catch-all. React had no `path="*"` route at all (frontend/src/App.tsx:183-190), so an
 * unknown URL rendered an empty document and left the visitor with no way back — behaviour
 * worth replacing rather than reproducing. The rewrite's own placeholder used to sit here,
 * which after the cutover would have told visitors a finished page "is not ported yet".
 */
@Component({
  selector: 'app-not-found',
  imports: [RouterLink, Button],
  template: `
    <div class="min-h-[70vh] flex flex-col items-center justify-center gap-3 px-6 text-center">
      <p class="font-mono text-sm tracking-widest text-muted-foreground">404</p>
      <h1 class="text-2xl font-bold tracking-tight sm:text-3xl">This page does not exist</h1>
      <p class="max-w-md text-sm text-muted-foreground">
        The link may be out of date, or the address may have a typo in it.
      </p>
      <a appButton routerLink="/" class="mt-2">Go to the home page</a>
    </div>
  `,
})
export class NotFound {}

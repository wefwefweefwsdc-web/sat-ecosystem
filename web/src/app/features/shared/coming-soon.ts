import { Component, inject } from '@angular/core';
import { Router } from '@angular/router';

/**
 * Stand-in for every route whose page has not been ported yet. Phase 0 only carries the
 * shells and the auth pages; each later phase replaces these with the real components.
 */
@Component({
  selector: 'app-coming-soon',
  template: `
    <div class="min-h-[50vh] flex flex-col items-center justify-center text-center gap-2">
      <p class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Angular rewrite</p>
      <h1 class="text-2xl font-bold">This page is not ported yet</h1>
      <p class="text-sm text-muted-foreground">
        <code class="rounded bg-muted px-1.5 py-0.5">{{ path }}</code> still lives in the React app for now.
      </p>
    </div>
  `,
})
export class ComingSoon {
  protected readonly path = inject(Router).url;
}

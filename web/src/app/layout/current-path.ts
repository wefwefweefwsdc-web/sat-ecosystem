import { inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map, startWith } from 'rxjs';

/** A signal of the current pathname (no query string), updated after every navigation. */
export function currentPath() {
  const router = inject(Router);
  const pathOf = () => router.url.split('?')[0].split('#')[0];
  return toSignal(
    router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(pathOf),
      startWith(pathOf()),
    ),
    { initialValue: pathOf() },
  );
}

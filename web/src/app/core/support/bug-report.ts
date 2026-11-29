import { Injectable, signal } from '@angular/core';

/**
 * Pages where a student is answering questions: the full exam, the guest trial exam, a
 * homework sitting and a math-vocab quiz. There Domla is bug reports only, and a report sent
 * from one is marked "during a test" for staff. The API keeps its own copy of this pattern in
 * `api/src/modules/reports/telegram.ts` (SITTING_PAGE); change both together.
 */
export const QUESTION_PAGE =
  /^\/(exam\/[^/]+|trial\/exam|courses\/[^/]+\/topics\/[^/]+\/homework|math-vocab\/units\/[^/]+\/quiz)\/?$/;

export const isQuestionPage = (path: string | null | undefined): boolean =>
  !!path && QUESTION_PAGE.test(path);

/**
 * Opens Domla's bug report from a page that cannot import Domla itself: the helper is loaded
 * on idle (`@defer` in app.ts), so the exam and homework pages only bump this counter and
 * Domla, whenever it has loaded, opens its report form for each new request.
 */
@Injectable({ providedIn: 'root' })
export class BugReport {
  readonly requests = signal(0);

  open(): void {
    this.requests.update((n) => n + 1);
  }
}

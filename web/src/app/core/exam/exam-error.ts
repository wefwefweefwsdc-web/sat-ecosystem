import { ErrorHandler, Injectable, Injector, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { environment } from '../../../environments/environment';
import { reportClientError } from '../telemetry/client-error';
import { STORAGE_KEY } from './exam.store';

/** Where the exam state is copied when the exam crashes, so nothing is lost. */
const BACKUP_KEY = 'exam-storage-backup';

/**
 * The Angular half of frontend/src/components/features/exam/ExamErrorBoundary.tsx.
 *
 * **Deviation.** React could wrap one route in a component that catches render errors from
 * its subtree; Angular has no render-error boundary at all, so a boundary cannot be
 * expressed as a component. What replaces it is a pair: this signal, and the ErrorHandler
 * below that sets it. The exam page reads `error()` and renders the same fallback the
 * React boundary rendered, which puts the user-visible behaviour back where it was — the
 * difference is that the crash is caught application-wide and filtered to the exam route,
 * rather than caught by the subtree itself.
 */
@Injectable({ providedIn: 'root' })
export class ExamErrorState {
  private readonly _error = signal<Error | null>(null);
  readonly error = this._error.asReadonly();

  /** Records a crash and backs the exam up, as componentDidCatch did. */
  report(error: Error): void {
    this._error.set(error);
    try {
      const state = localStorage.getItem(STORAGE_KEY);
      if (state) localStorage.setItem(BACKUP_KEY, state);
    } catch {
      // A full or blocked localStorage must not turn one crash into two.
    }
  }

  clear(): void {
    this._error.set(null);
  }
}

/**
 * Replaces Angular's default ErrorHandler: still logs, and additionally hands the error to
 * ExamErrorState while the user is inside `/exam/…`. Errors on every other route are left
 * alone, so this stays as narrow as the React boundary was.
 *
 * It is also where a crash leaves the browser. `provideBrowserGlobalErrorListeners()` routes
 * `window.onerror` and unhandled promise rejections here as well, so this one hook covers
 * everything the page can throw; core/telemetry/client-error.ts does the sending, on every
 * route rather than only inside the exam, and carries its own budget so that a component
 * throwing on every change detection cannot flood anything.
 */
@Injectable()
export class ExamErrorHandler extends ErrorHandler {
  // Injected lazily: the ErrorHandler is constructed before the router exists.
  private readonly injector = inject(Injector);

  override handleError(error: unknown): void {
    super.handleError(error);
    // Before the route check, and outside its try: a crash on any route is worth knowing about,
    // and reporting must not be skipped because the router happened to be unavailable.
    reportClientError(error, environment.apiUrl);
    try {
      if (!this.injector.get(Router).url.startsWith('/exam/')) return;
      this.injector
        .get(ExamErrorState)
        .report(error instanceof Error ? error : new Error(String(error)));
    } catch {
      // Never let the handler throw — it would replace the real error with its own.
    }
  }
}

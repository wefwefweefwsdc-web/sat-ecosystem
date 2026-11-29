import { HttpErrorResponse } from '@angular/common/http';

/** FastAPI/Hono error bodies: {"detail": "text"} or 422 {"detail": [{msg, loc, ...}]}. */
interface DetailBody {
  detail?: string | { msg: string }[];
}

/**
 * The message every React page derives by hand from an axios error:
 * a string `detail` as-is, a 422 list joined by ", ", otherwise the fallback.
 */
export function apiErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof HttpErrorResponse) {
    const body = err.error as DetailBody | null | undefined;
    const detail = body?.detail;
    if (typeof detail === 'string' && detail) return detail;
    if (Array.isArray(detail) && detail.length) return detail.map((e) => e.msg).join(', ');
  }
  return fallback;
}

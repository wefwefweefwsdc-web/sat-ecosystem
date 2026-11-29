import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';

export type QueryParams = Record<string, string | number | boolean | null | undefined>;

/**
 * The one door to the API, the Angular counterpart of frontend/src/lib/axios.ts.
 *
 * Every call is relative to /api/v1 and carries cookies (`withCredentials`) so the
 * httpOnly refresh cookie set by /auth/login reaches /auth/refresh. Bearer tokens and the
 * 401 -> refresh -> retry dance live in auth.interceptor.ts, not here.
 */
@Injectable({ providedIn: 'root' })
export class ApiClient {
  private readonly http = inject(HttpClient);
  readonly baseUrl = environment.apiUrl.replace(/\/$/, '');

  url(path: string): string {
    if (path.startsWith('http')) return path;
    return this.baseUrl + (path.startsWith('/') ? path : '/' + path);
  }

  get<T>(path: string, params?: QueryParams, context?: HttpContext): Observable<T> {
    return this.http.get<T>(this.url(path), { params: toParams(params), withCredentials: true, context });
  }

  post<T>(path: string, body?: unknown, params?: QueryParams, context?: HttpContext): Observable<T> {
    return this.http.post<T>(this.url(path), body ?? null, { params: toParams(params), withCredentials: true, context });
  }

  put<T>(path: string, body?: unknown): Observable<T> {
    return this.http.put<T>(this.url(path), body ?? null, { withCredentials: true });
  }

  patch<T>(path: string, body?: unknown): Observable<T> {
    return this.http.patch<T>(this.url(path), body ?? null, { withCredentials: true });
  }

  delete<T>(path: string, params?: QueryParams): Observable<T> {
    return this.http.delete<T>(this.url(path), { params: toParams(params), withCredentials: true });
  }

  /**
   * A binary GET. `/ocr/jobs/{id}/page-image/{n}` is behind the admin guard, so the page image
   * cannot simply be an `<img src>` — the browser would send that request without the bearer
   * token and get a 401. React solved it the same way (axios `responseType: 'blob'` in
   * PDFPageViewer), and the caller turns the Blob into an object URL it must revoke later.
   */
  blob(path: string, params?: QueryParams): Observable<Blob> {
    return this.http.get(this.url(path), {
      params: toParams(params),
      withCredentials: true,
      responseType: 'blob',
    });
  }
}

function toParams(params?: QueryParams): HttpParams | undefined {
  if (!params) return undefined;
  let out = new HttpParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    out = out.set(key, String(value));
  }
  return out;
}

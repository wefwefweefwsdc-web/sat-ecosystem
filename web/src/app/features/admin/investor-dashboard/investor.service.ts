import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import { ApiClient } from '../../../core/api/api-client';
import { PUBLIC_REQUEST } from '../../../core/auth';
import type {
  InvestorCohortsResponse,
  InvestorDashboardResponse,
  InvestorFunnelResponse,
  InvestorLinkCreate,
  InvestorLinkCreated,
  InvestorLinkOut,
  InvestorPeriod,
} from './investor.types';

@Injectable({ providedIn: 'root' })
export class InvestorService {
  private readonly api = inject(ApiClient);
  private readonly http = inject(HttpClient);

  overview(period: InvestorPeriod, token?: string | null): Observable<InvestorDashboardResponse> {
    return this.read('/analytics/investor/overview', period, token);
  }

  funnel(period: InvestorPeriod, token?: string | null): Observable<InvestorFunnelResponse> {
    return this.read('/analytics/investor/funnel', period, token);
  }

  cohorts(period: InvestorPeriod, token?: string | null): Observable<InvestorCohortsResponse> {
    return this.read('/analytics/investor/cohorts', period, token);
  }

  listLinks(): Observable<InvestorLinkOut[]> {
    return this.api.get<InvestorLinkOut[]>('/analytics/investor/links');
  }

  createLink(body: InvestorLinkCreate): Observable<InvestorLinkCreated> {
    return this.api.post<InvestorLinkCreated>('/analytics/investor/links', body);
  }

  revokeLink(id: number): Observable<InvestorLinkOut> {
    return this.api.post<InvestorLinkOut>(`/analytics/investor/links/${id}/revoke`);
  }

  /**
   * An admin reads with their own session; an investor with the link's token alone. PUBLIC_REQUEST
   * keeps the interceptor from attaching a bearer or attempting a refresh on the investor's behalf.
   */
  private read<T>(path: string, period: InvestorPeriod, token?: string | null): Observable<T> {
    if (!token) return this.api.get<T>(path, { period });
    return this.http.get<T>(this.api.url(path), {
      params: { period },
      headers: { 'X-Investor-Token': token },
      context: new HttpContext().set(PUBLIC_REQUEST, true),
    });
  }
}

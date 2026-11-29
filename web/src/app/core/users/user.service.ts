import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';
import type { UserResponse } from '../auth/auth.types';

/** What PATCH /users/me accepts. A null clears the field, which is what an empty box means. */
export interface UpdateMeData {
  full_name?: string | null;
  phone?: string | null;
  /** So a pupil who registered before this existed can supply one from the share card. */
  parent_phone?: string | null;
  avatar_url?: string | null;
}

/**
 * The /users/me half of the API. React's ProfilePage reached for the axios instance
 * directly; here it goes through a service so the page stays free of HTTP detail.
 */
@Injectable({ providedIn: 'root' })
export class UserService {
  private readonly api = inject(ApiClient);

  updateMe(data: UpdateMeData): Observable<UserResponse> {
    return this.api.patch<UserResponse>('/users/me', data);
  }
}

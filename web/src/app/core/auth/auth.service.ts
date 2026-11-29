import type { HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, tap } from 'rxjs';
import { ApiClient } from '../api/api-client';
import { REFRESH_TOKEN_KEY, TOKEN_KEY } from './auth.store';
import type { AuthResponse, LoginCredentials, MessageResponse, RegisterData, UserResponse } from './auth.types';

/**
 * Port of frontend/src/services/auth.ts. Thin: one method per endpoint, no UI concerns.
 *
 * Web receives the refresh token in an httpOnly cookie, but if the API ever returns one in
 * the body (mobile does this) it is kept in localStorage and sent back in the refresh body,
 * exactly like the React service did.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly api = inject(ApiClient);

  login(credentials: LoginCredentials): Observable<AuthResponse> {
    return this.api.post<AuthResponse>('/auth/login', credentials).pipe(tap(storeRefreshToken));
  }

  register(data: RegisterData): Observable<UserResponse> {
    return this.api.post<UserResponse>('/auth/register', data);
  }

  /** `context` lets a caller opt out of interceptor behaviour — see SILENT_AUTH_FAILURE. */
  getMe(context?: HttpContext): Observable<UserResponse> {
    return this.api.get<UserResponse>('/users/me', undefined, context);
  }

  refresh(): Observable<AuthResponse> {
    const stored = read(REFRESH_TOKEN_KEY);
    const body = stored ? { refresh_token: stored } : undefined;
    return this.api.post<AuthResponse>('/auth/refresh', body).pipe(
      tap((res) => {
        write(TOKEN_KEY, res.access_token);
        storeRefreshToken(res);
      }),
    );
  }

  logout(): Observable<MessageResponse> {
    return this.api.post<MessageResponse>('/auth/logout');
  }

  forgotPassword(email: string): Observable<MessageResponse> {
    return this.api.post<MessageResponse>('/auth/forgot-password', { email });
  }

  resetPassword(token: string, newPassword: string): Observable<MessageResponse> {
    return this.api.post<MessageResponse>('/auth/reset-password', { token, new_password: newPassword });
  }

  changePassword(currentPassword: string, newPassword: string): Observable<MessageResponse> {
    return this.api.post<MessageResponse>('/auth/change-password', {
      current_password: currentPassword,
      new_password: newPassword,
    });
  }
}

function storeRefreshToken(res: AuthResponse): void {
  if (res.refresh_token) write(REFRESH_TOKEN_KEY, res.refresh_token);
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

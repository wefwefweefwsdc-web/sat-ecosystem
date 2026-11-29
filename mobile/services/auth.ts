import api from '../lib/axios';
import { useAuthStore } from '../store/auth';
import type { User, AuthResponse } from '../types/auth';

export const authService = {
  login: (email: string, password: string): Promise<AuthResponse> =>
    api.post<AuthResponse>('/auth/login', { email, password }).then(r => r.data),

  register: (data: { email: string; password: string; full_name: string; phone?: string }): Promise<AuthResponse> =>
    api.post<AuthResponse>('/auth/register', data).then(r => r.data),

  me: (token?: string): Promise<User> =>
    api.get<User>('/auth/me', token ? { headers: { Authorization: `Bearer ${token}` } } : undefined)
      .then(r => r.data),

  /**
   * Revoke this device's session server-side. The refresh token is read now, not kept from
   * sign-in: the server rotates it on every refresh, so the sign-in one is usually dead. With
   * none held there is no body at all -- `{}` would be a 422.
   */
  logout: (): Promise<void> => {
    const refresh_token = useAuthStore.getState().refreshToken;
    return api.post('/auth/logout', refresh_token ? { refresh_token } : undefined).then(() => {});
  },

  /**
   * Close the signed-in account for good. The password is re-checked server-side; the token
   * alone is not enough, because this is the one call that cannot be undone afterwards.
   *
   * DELETE carries a body here, which axios only sends under `data`.
   */
  deleteAccount: (password: string): Promise<void> =>
    api.delete('/users/me', { data: { password } }).then(() => {}),
};

export const usersService = {
  list: (params?: { search?: string; page?: number; limit?: number }): Promise<{ users: User[]; total: number }> =>
    api.get('/users', { params: { limit: 50, ...params } }).then(r => r.data),

  getUser: (userId: number): Promise<User> =>
    api.get(`/users/${userId}`).then(r => r.data),
};

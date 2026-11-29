import { create } from 'zustand';
import { storage } from '../lib/secureStore';
import type { User } from '../types/auth';
import { forgetPurchaser } from '../lib/purchases';

interface AuthState {
  user: User | null;
  token: string | null;
  /** The server rotates this on every refresh, so it is only good until the next one. */
  refreshToken: string | null;
  isAuthenticated: boolean;
  setAuth: (user: User, token: string, refreshToken?: string) => Promise<void>;
  /** After a refresh: the new access token, and the rotated refresh token when one came back. */
  setTokens: (token: string, refreshToken?: string) => Promise<void>;
  /** A fresh /auth/me — the plan changes when a purchase lands, here or on the website. */
  setUser: (user: User) => Promise<void>;
  logout: () => Promise<void>;
  loadFromStorage: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  token: null,
  refreshToken: null,
  isAuthenticated: false,

  setAuth: async (user, token, refreshToken) => {
    await storage.setItem('token', token);
    if (refreshToken) await storage.setItem('refresh_token', refreshToken);
    await storage.setItem('user', JSON.stringify(user));
    set(s => ({ user, token, refreshToken: refreshToken || s.refreshToken, isAuthenticated: true }));
  },

  setTokens: async (token, refreshToken) => {
    await storage.setItem('token', token);
    if (refreshToken) await storage.setItem('refresh_token', refreshToken);
    set(s => ({ token, refreshToken: refreshToken || s.refreshToken }));
  },

  setUser: async (user) => {
    if (!get().isAuthenticated || get().user?.id !== user.id) return;
    await storage.setItem('user', JSON.stringify(user));
    set({ user });
  },

  logout: async () => {
    void forgetPurchaser();
    await storage.removeItem('token');
    await storage.removeItem('refresh_token');
    await storage.removeItem('user');
    set({ user: null, token: null, refreshToken: null, isAuthenticated: false });
  },

  loadFromStorage: async () => {
    const token = await storage.getItem('token');
    const refreshToken = await storage.getItem('refresh_token');
    const userStr = await storage.getItem('user');
    if (token && userStr) {
      try {
        const user = JSON.parse(userStr) as User;
        set({ user, token, refreshToken, isAuthenticated: true });
      } catch {
        // corrupted storage
      }
    }
  },
}));

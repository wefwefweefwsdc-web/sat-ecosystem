import { Injectable, computed, signal } from '@angular/core';
import type { User } from './auth.types';

/**
 * Port of frontend/src/store/auth.ts (Zustand + persist).
 *
 * Same localStorage keys and the same persisted shape ("auth-storage" holding
 * {state: {user, isAuthenticated}, version: 0}, plus "token" and "refresh_token"), so during
 * the side-by-side period a browser can switch between the React and Angular builds without
 * being logged out. State is a pair of signals; consumers read them through computed()
 * views, which is the Angular equivalent of a Zustand selector.
 */
const STORAGE_KEY = 'auth-storage';
export const TOKEN_KEY = 'token';
export const REFRESH_TOKEN_KEY = 'refresh_token';

interface Persisted {
  state: { user: User | null; isAuthenticated: boolean };
  version: number;
}

@Injectable({ providedIn: 'root' })
export class AuthStore {
  private readonly _user = signal<User | null>(null);
  private readonly _token = signal<string | null>(null);

  readonly user = this._user.asReadonly();
  readonly token = this._token.asReadonly();
  readonly isAuthenticated = computed(() => this._user() !== null);
  readonly role = computed(() => this._user()?.role);

  constructor() {
    this.hydrate();
  }

  setAuth(user: User, token: string): void {
    this._user.set(user);
    this._token.set(token);
    safeSet(TOKEN_KEY, token);
    this.persist();
  }

  setUser(user: User | null): void {
    this._user.set(user);
    this.persist();
  }

  logout(): void {
    this._user.set(null);
    this._token.set(null);
    safeRemove(TOKEN_KEY);
    safeRemove(REFRESH_TOKEN_KEY);
    this.persist();
  }

  private hydrate(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<Persisted>;
        const user = parsed.state?.user ?? null;
        this._user.set(parsed.state?.isAuthenticated && user ? user : null);
      }
      this._token.set(localStorage.getItem(TOKEN_KEY));
    } catch {
      this._user.set(null);
    }
  }

  private persist(): void {
    const data: Persisted = {
      state: { user: this._user(), isAuthenticated: this._user() !== null },
      version: 0,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      /* storage may be unavailable (private mode); the session still works in memory */
    }
  }
}

/**
 * Remove every trace of a session from localStorage.
 *
 * A plain function rather than a method because the interceptor has to be able to do this from
 * inside an HTTP pipeline, without injecting the store. The point of it living here is that the
 * key names live here too: the interceptor used to remove a key called 'user', which nothing has
 * ever written — the persisted user is under "auth-storage" — so a session survived its
 * own forced logout, hydrate() restored it on the next load, and the logout happened again.
 */
export function clearPersistedAuth(): void {
  safeRemove(STORAGE_KEY);
  safeRemove(TOKEN_KEY);
  safeRemove(REFRESH_TOKEN_KEY);
}

function safeSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function safeRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

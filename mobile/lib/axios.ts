import axios from 'axios';
import { storage } from './secureStore';
import { useAuthStore } from '../store/auth';

const API_URL =
  process.env.EXPO_PUBLIC_API_URL ??
  'https://satecosystem.uz/api/v1';

const api = axios.create({ baseURL: API_URL, timeout: 20000 });

let isRefreshing = false;
let failedQueue: { resolve: (t: string) => void; reject: (e: unknown) => void }[] = [];

function processQueue(error: unknown, token: string | null) {
  failedQueue.forEach(p => (error ? p.reject(error) : p.resolve(token!)));
  failedQueue = [];
}

api.interceptors.request.use(async config => {
  // Tells the API this is the phone app, so GET /courses lists only the courses an admin has
  // switched on for it (Admin → Mobile app). Builds without it are recognised by user agent.
  config.headers['X-Client'] = 'app';
  const token = await storage.getItem('token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  res => res,
  async error => {
    const original = error.config;
    // A 401 from sign-in itself is a wrong email or password, not an expired session: there is
    // nothing to refresh, and the login screen needs the original response to say so.
    const isSignIn = original?.url?.endsWith('/auth/login');
    if (!original || error.response?.status !== 401 || original._retry || isSignIn) {
      return Promise.reject(error);
    }
    original._retry = true;

    if (isRefreshing) {
      return new Promise((resolve, reject) => {
        failedQueue.push({
          resolve: (token: string) => {
            original.headers.Authorization = `Bearer ${token}`;
            resolve(api(original));
          },
          reject,
        });
      });
    }

    isRefreshing = true;
    try {
      const refreshToken = await storage.getItem('refresh_token');
      if (!refreshToken) throw new Error('No refresh token');
      const { data } = await axios.post(`${API_URL}/auth/refresh`, { refresh_token: refreshToken }, { timeout: 20000 });
      const newToken: string = data.access_token;
      // Each refresh rotates the refresh token and revokes the one just spent, so the new one
      // has to replace it -- keep the old one and the NEXT refresh signs the user out. Through
      // the store, so its copies (what logout revokes) move with the stored ones.
      await useAuthStore.getState().setTokens(newToken, data.refresh_token ?? undefined);
      processQueue(null, newToken);
      original.headers.Authorization = `Bearer ${newToken}`;
      return api(original);
    } catch (err) {
      processQueue(err, null);
      // Clear storage AND reset Zustand auth state so the app redirects to login
      await storage.removeItem('token');
      await storage.removeItem('refresh_token');
      useAuthStore.getState().logout();
      return Promise.reject(err);
    } finally {
      isRefreshing = false;
    }
  }
);

export default api;

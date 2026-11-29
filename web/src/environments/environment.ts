/**
 * Same role as VITE_API_URL in the React app. A relative base keeps the browser on the same
 * origin: `ng serve` proxies /api to :3000 (proxy.conf.json) and in production Hono serves the
 * Angular build itself, so no CORS is involved in either case.
 */
export const environment = {
  production: false,
  apiUrl: '/api/v1',
};

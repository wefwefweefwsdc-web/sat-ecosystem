/**
 * Resolves image URLs coming from the API.
 *
 * The backend stores some images as absolute URLs, some as data: URIs, and
 * some as server-relative paths (e.g. "/static/uploads/abc.png"). A relative
 * path handed straight to <Image> or to a WebView sourced from `html` resolves
 * against about:blank and silently fails to load, which is why some questions
 * appeared to have no photo.
 */
const API_URL =
  process.env.EXPO_PUBLIC_API_URL ??
  'https://satecosystem.uz/api/v1';

/** Origin of the backend, without the /api/v1 suffix. */
export const API_ORIGIN = API_URL.replace(/\/api\/v\d+\/?$/, '');

export function resolveMediaUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (/^(https?:|data:|file:|blob:)/i.test(trimmed)) return trimmed;
  return `${API_ORIGIN}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

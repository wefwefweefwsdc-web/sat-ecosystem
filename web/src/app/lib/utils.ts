import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { environment } from '../../environments/environment';

/** Port of frontend/src/lib/utils.ts: merge Tailwind classes, later ones win. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/**
 * Uploaded images are stored as "/static/..." paths. When the API lives on another host the
 * path is prefixed with that host (minus the /api/v1 suffix); on the same origin it is
 * returned untouched.
 */
export function getFullImageUrl(url: string | null | undefined): string {
  if (!url) return '';
  if (/^(https?:)?\/\//.test(url) || url.startsWith('data:') || url.startsWith('blob:')) return url;
  const base = environment.apiUrl;
  if (!/^https?:\/\//.test(base)) return url;
  return base.replace(/\/api\/v1\/?$/, '') + url;
}

export const SOCIAL_LINKS = {
  telegram: 'https://t.me/satislomxon',
  instagram: 'https://www.instagram.com/sat_club.uz',
  youtube: 'https://www.youtube.com/@satislomxon',
} as const;

/** "Azizbek Karimov" → "AK"; falls back to the given default. */
export function initials(fullName: string | null | undefined, fallback: string): string {
  if (!fullName) return fallback;
  return fullName
    .split(' ')
    .map((n) => n[0] ?? '')
    .join('')
    .toUpperCase()
    .slice(0, 2);
}

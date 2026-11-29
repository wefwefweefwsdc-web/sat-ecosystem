export const LIGHT = {
  bg: '#F8F9FC',
  surface: '#FFFFFF',
  surfaceAlt: '#F1F5F9',
  text: '#0F172A',
  textSub: '#64748B',
  textMuted: '#94A3B8',
  accent: '#2563EB',
  accentSoft: '#EFF6FF',
  border: '#E8ECF0',
  tabBg: '#FFFFFF',
  tabBorder: '#EEF2F7',
} as const;

export const DARK = {
  bg: '#0D1117',
  surface: '#161B22',
  surfaceAlt: '#21262D',
  text: '#E6EDF3',
  textSub: '#8B949E',
  textMuted: '#484F58',
  accent: '#58A6FF',
  accentSoft: '#1C2A3A',
  border: '#30363D',
  tabBg: '#161B22',
  tabBorder: '#30363D',
} as const;

/** Either palette: the same keys, any colour (the `as const` literals above would make DARK not fit LIGHT). */
export type AppColors = { readonly [K in keyof typeof LIGHT]: string };

import { useThemeStore } from '../store/theme';
import { LIGHT, DARK } from './colors';

export function useColors() {
  const isDark = useThemeStore(s => s.isDark);
  return isDark ? DARK : LIGHT;
}

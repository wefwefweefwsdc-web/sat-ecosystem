import { create } from 'zustand';
import { storage } from '../lib/secureStore';

interface ThemeState {
  isDark: boolean;
  toggle: () => void;
  setDark: (v: boolean) => void;
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  isDark: false,
  toggle: () => {
    const next = !get().isDark;
    storage.setItem('theme_dark', next ? '1' : '0').catch(() => {});
    set({ isDark: next });
  },
  setDark: (v: boolean) => {
    storage.setItem('theme_dark', v ? '1' : '0').catch(() => {});
    set({ isDark: v });
  },
}));

export async function loadTheme() {
  try {
    const val = await storage.getItem('theme_dark');
    if (val !== null) {
      useThemeStore.getState().setDark(val === '1');
    }
  } catch {}
}

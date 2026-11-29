import { useEffect } from 'react';
import { create } from 'zustand';
import { storage } from './secureStore';
import { useAuthStore } from '../store/auth';

/**
 * Who answers the AI features. It must name the provider behind the API's AI_BASE_URL: the consent
 * below is only honest while it does (App Store 5.1.2(i)). Changing provider means updating this and
 * bumping the key version, so everyone is asked again.
 */
export const AI_PROVIDER = 'Groq, Inc.';
export const PRIVACY_URL = 'https://satecosystem.uz/privacy';

const keyFor = (userId: number | string | null) => `ai_consent_v1_${userId ?? 'anon'}`;

interface AiConsentState {
  byUser: Record<string, boolean>;
  load: (key: string) => Promise<void>;
  grant: (key: string) => Promise<void>;
}

const useConsentStore = create<AiConsentState>((set, get) => ({
  byUser: {},
  load: async (key) => {
    if (key in get().byUser) return;
    let granted = false;
    try { granted = (await storage.getItem(key)) === 'granted'; } catch { /* unreadable: ask again */ }
    set((s) => (key in s.byUser ? s : { byUser: { ...s.byUser, [key]: granted } }));
  },
  grant: async (key) => {
    set((s) => ({ byUser: { ...s.byUser, [key]: true } }));
    try { await storage.setItem(key, 'granted'); } catch { /* still granted for this session */ }
  },
}));

/** Per account, remembered on the device. Nothing is sent to the AI until `granted`. */
export function useAiConsent() {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const key = keyFor(userId);
  const value = useConsentStore((s) => s.byUser[key]);
  const load = useConsentStore((s) => s.load);
  const grantKey = useConsentStore((s) => s.grant);
  useEffect(() => { void load(key); }, [key, load]);
  return { ready: value !== undefined, granted: value === true, grant: () => { void grantKey(key); } };
}

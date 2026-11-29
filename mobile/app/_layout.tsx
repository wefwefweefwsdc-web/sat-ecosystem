import { useClientHeartbeat } from '../lib/heartbeat';
import { Platform, View, ActivityIndicator } from 'react-native';
import { AiAssistant } from '../components/AiAssistant';
import { useEffect, useRef, useState } from 'react';
import { Stack, useRouter, useSegments, usePathname } from 'expo-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useAuthStore } from '../store/auth';

// A render crash on any screen shows expo-router's error screen (with Retry) instead of a dead app.
export { ErrorBoundary } from 'expo-router';

const queryClient = new QueryClient();

export default function RootLayout() {
  useClientHeartbeat();
  const { loadFromStorage, isAuthenticated, user } = useAuthStore();
  const [authLoaded, setAuthLoaded] = useState(false);
  const router = useRouter();
  const segments = useSegments();
  const pathname = usePathname();
  const previousUser = useRef<number | null>(null);
  useEffect(() => { if (previousUser.current !== null && previousUser.current !== (user?.id ?? null)) queryClient.clear(); previousUser.current = user?.id ?? null; }, [user?.id]);

  useEffect(() => {
    // SecureStore can reject (e.g. a keystore entry that no longer decrypts). The app must still
    // get past this point, signed out, instead of never redirecting anywhere.
    const preview = __DEV__ && Platform.OS === 'web' && process.env.EXPO_PUBLIC_PREVIEW === '1'
      && typeof window !== 'undefined' && ['localhost','127.0.0.1'].includes(window.location.hostname);
    const initialize = preview
      ? import('../preview/fixtures').then(m => m.startPreview())
      : loadFromStorage();
    initialize.catch(() => {}).finally(() => setAuthLoaded(true));
  }, []);

  useEffect(() => {
    if (!authLoaded) return;
    if (!isAuthenticated) {
      if (segments[0] !== '(auth)') router.replace('/(auth)/login');
    } else if (user?.role === 'admin' || user?.role === 'teacher') {
      if (segments[0] !== '(admin)') router.replace('/(admin)/students');
    } else {
      if (segments[0] !== '(student)') router.replace('/(student)/home');
    }
  }, [authLoaded, isAuthenticated, user?.role, segments[0]]);

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        {authLoaded ? <Stack screenOptions={{ headerShown: false }} /> : <View style={{flex:1,alignItems:'center',justifyContent:'center'}}><ActivityIndicator accessibilityLabel="Loading account" /></View>}
        {authLoaded && isAuthenticated && !pathname.startsWith('/plans') && <AiAssistant pagePath={pathname.replace(/^\//, '')} />}
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

import { useEffect } from 'react';
import { AppState, View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Tabs, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Home, Brain, User, BookOpen } from 'lucide-react-native';
import { useThemeStore, loadTheme } from '../../store/theme';
import { LIGHT, DARK } from '../../lib/colors';
import { useAuthStore } from '../../store/auth';
import { authService } from '../../services/auth';
import { identifyPurchaser } from '../../lib/purchases';

/**
 * Keep the plan current: a month bought on the website, or a store purchase confirmed by the
 * webhook, changes `/auth/me`, and the copy saved at sign-in would otherwise never notice.
 * Also signs the pupil in to RevenueCat, so a purchase made here lands on their account.
 */
function useAccountSync() {
  const userId = useAuthStore(s => s.user?.id);
  useEffect(() => {
    if (!userId) return;
    void identifyPurchaser(userId).catch(() => {});
    const refresh = () =>
      authService.me().then(u => useAuthStore.getState().setUser(u)).catch(() => {});
    refresh();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
    return () => sub.remove();
  }, [userId]);
}

type Tab = {
  name: string;
  label: string;
  icon: React.ComponentType<{ size: number; color: string }>;
  isActive: (route: string) => boolean;
};

const TABS: Tab[] = [
  {
    name: 'vocab/index',
    label: 'Words',
    icon: Brain,
    isActive: r => r === 'vocab/index' || r.startsWith('vocab/') || r.startsWith('math-vocab/'),
  },
  {
    name: 'home',
    label: 'Today',
    icon: Home,
    isActive: r => r === 'home',
  },
  { name: 'courses/index', label: 'Courses', icon: BookOpen, isActive: r => r === 'courses/index' || r.startsWith('courses/') },
  {
    name: 'profile',
    label: 'Profile',
    icon: User,
    isActive: r => r === 'profile' || r === 'plans',
  },
];

// Screens with their own bottom controls: a paper's Back / Next bar, the card deck's buttons,
// the quiz's Next / Hand in bar. The tabs would only crowd them.
const FOCUS_ROUTES = new Set([
  'courses/[courseId]/[topicId]/homework/index',
  'courses/[courseId]/unit-test/[attemptId]',
  'vocab/study/[setId]',
  'math-vocab/[unitId]/study',
  'math-vocab/[unitId]/quiz',
]);

function CustomTabBar({ state, navigation }: any) {
  const insets = useSafeAreaInsets();
  const isDark = useThemeStore(s => s.isDark);
  const C = isDark ? DARK : LIGHT;

  const barH = 60 + insets.bottom;
  const activeRoute = state.routes[state.index]?.name ?? '';

  if (FOCUS_ROUTES.has(activeRoute)) return null;

  const go = (name: string) => {
    const route = state.routes.find((r: any) => r.name === name);
    if (!route) return;
    const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
    if (state.routes[state.index]?.name !== name && !event.defaultPrevented) {
      navigation.navigate(name);
    }
  };

  return (
    <View
      style={[
        styles.tabBar,
        { height: barH, paddingBottom: insets.bottom, backgroundColor: C.tabBg, borderTopColor: C.tabBorder },
      ]}
    >
      {TABS.map(tab => {
        const active = tab.isActive(activeRoute);
        const Icon = tab.icon;
        const color = active ? C.accent : C.textMuted;

        return (
          <TouchableOpacity
            key={tab.name}
            accessibilityRole="tab"
            accessibilityLabel={tab.label}
            accessibilityState={{ selected: active }}
            style={styles.tabItem}
            onPress={() => go(tab.name)}
            activeOpacity={0.65}
          >
            <Icon size={22} color={color} />
            <Text style={[styles.tabLabel, { color }]}>{tab.label}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

export default function StudentLayout() {
  useEffect(() => { loadTheme(); }, []);
  useAccountSync();
  const pathname = usePathname();
  const pagePath = pathname.split('/').filter(Boolean).join('/') || 'home';

  return (
    <>
      {/* Not on the paywall: the floating button would cover the renewal terms the stores require. */}
      <Tabs
        initialRouteName="home"
        tabBar={(props) => <CustomTabBar {...props} />}
        screenOptions={{ headerShown: false }}
      >
        <Tabs.Screen name="home" />
        <Tabs.Screen name="vocab/index" />
        <Tabs.Screen name="courses/index" />
        <Tabs.Screen name="profile" />

        {/* Non-tab screens */}
        <Tabs.Screen name="math-vocab/index" options={{ href: null }} />
        <Tabs.Screen name="courses/[courseId]" options={{ href: null }} />
        <Tabs.Screen name="courses/[courseId]/[topicId]/index" options={{ href: null }} />
        <Tabs.Screen name="courses/[courseId]/[topicId]/lessons/[lessonId]" options={{ href: null }} />
        <Tabs.Screen name="courses/[courseId]/[topicId]/homework/index" options={{ href: null }} />
        <Tabs.Screen name="courses/[courseId]/[topicId]/homework/review" options={{ href: null }} />
        <Tabs.Screen name="courses/[courseId]/unit-test/[attemptId]" options={{ href: null }} />
        <Tabs.Screen name="courses/[courseId]/unit-test/review" options={{ href: null }} />
        <Tabs.Screen name="vocab/[bookId]" options={{ href: null }} />
        <Tabs.Screen name="vocab/study/[setId]" options={{ href: null }} />
        <Tabs.Screen name="math-vocab/[unitId]/study" options={{ href: null }} />
        <Tabs.Screen name="math-vocab/[unitId]/quiz" options={{ href: null }} />
        <Tabs.Screen name="math-vocab/[unitId]/review" options={{ href: null }} />
        <Tabs.Screen name="classes/index" options={{ href: null }} />
        <Tabs.Screen name="plans" options={{ href: null }} />
      </Tabs>
    </>
  );
}

const styles = StyleSheet.create({
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 8,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 10,
    gap: 4,
  },
  tabLabel: {
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
});

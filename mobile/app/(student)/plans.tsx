import { PaymePlan } from '../../components/PaymePlan';
import { paymentChannel } from '../../lib/paymentPolicy';
import { useEffect, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet, ActivityIndicator, Alert, Linking, Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, Stack, Redirect } from 'expo-router';
import { ChevronLeft, Check, Zap, BookOpen, PlayCircle, Brain, Sparkles } from 'lucide-react-native';
import type { PurchasesPackage } from 'react-native-purchases';
import { usePlan, PLANS_VISIBLE } from '../../lib/plan';
import { useColors } from '../../lib/useColors';
import { useAuthStore } from '../../store/auth';
import { authService } from '../../services/auth';
import {
  buyPackage, getStandardPackage, openManageSubscriptions, purchaseErrorMessage,
  purchasesAvailable, restorePurchases, identifyPurchaser,
} from '../../lib/purchases';

const PRIVACY_URL = 'https://satecosystem.uz/privacy';
// Apple's standard licence agreement; App Store guideline 3.1.2 wants a Terms of Use link.
const TERMS_URL = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';

const PERKS = [
  { icon: BookOpen, text: 'Every lesson in every course' },
  { icon: PlayCircle, text: 'All video explanations' },
  { icon: Brain, text: 'Full SAT and math vocabulary' },
  { icon: Sparkles, text: 'Unlimited AI study help' },
];

/**
 * After the store says "paid", the access itself arrives through RevenueCat's webhook to our
 * API, usually within seconds. Poll /auth/me until it shows, rather than trusting the phone.
 */
async function waitForAccess(): Promise<boolean> {
  for (let i = 0; i < 10; i++) {
    try {
      const me = await authService.me();
      await useAuthStore.getState().setUser(me);
      if (me.subscription_plan && me.subscription_plan !== 'free') return true;
    } catch {
      // keep trying
    }
    await new Promise(r => setTimeout(r, 1500));
  }
  return false;
}

/** "P1M" → "month"; anything unexpected reads as the store's own title. */
function periodLabel(pkg: PurchasesPackage): string {
  const p = pkg.product.subscriptionPeriod ?? '';
  if (p === 'P1M') return 'month';
  if (p === 'P1Y') return 'year';
  if (p === 'P1W') return 'week';
  if (p === 'P3M') return '3 months';
  if (p === 'P6M') return '6 months';
  return 'period';
}

export default function PlansScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const C = useColors();
  const userId = useAuthStore(s => s.user?.id);
  const plan = usePlan();
  const isPremium = plan !== 'free';

  const [pkg, setPkg] = useState<PurchasesPackage | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'buy' | 'restore' | null>(null);

  useEffect(() => {
    let alive = true;
    if (paymentChannel(Platform.OS, process.env.EXPO_PUBLIC_DISTRIBUTION_CHANNEL) === 'payme') { setLoading(false); return; }
    (userId ? identifyPurchaser(userId) : Promise.resolve()).then(() => getStandardPackage())
      .then(p => alive && setPkg(p))
      .catch(() => alive && setPkg(null))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [userId]);

  if (paymentChannel(Platform.OS, process.env.EXPO_PUBLIC_DISTRIBUTION_CHANNEL) === 'payme') return <PaymePlan />;
  if (!PLANS_VISIBLE) return <Redirect href="/(student)/profile" />;

  const storeName = Platform.OS === 'ios' ? 'App Store' : 'Google Play';

  const subscribe = async () => {
    if (!pkg) return;
    setBusy('buy');
    try {
      const result = await buyPackage(pkg, userId!);
      if (result === 'cancelled') return;
      const opened = await waitForAccess();
      Alert.alert(
        opened ? 'Welcome to Standard!' : 'Payment received',
        opened
          ? 'Every lesson is unlocked, here and on the website.'
          : 'Your access will open in a minute. Pull to refresh or reopen the app.',
      );
      if (opened) router.back();
    } catch (e) {
      Alert.alert('Purchase failed', purchaseErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const restore = async () => {
    setBusy('restore');
    try {
      const found = await restorePurchases(userId!);
      const opened = found && (await waitForAccess());
      Alert.alert(
        found ? 'Purchases restored' : 'Nothing to restore',
        found
          ? opened ? 'Standard is active on your account.' : 'Your access will open in a minute.'
          : `This ${storeName} account has no Standard subscription.`,
      );
    } catch (e) {
      Alert.alert('Restore failed', purchaseErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={[styles.outer, { backgroundColor: C.bg, paddingTop: insets.top }]}>
        <View style={styles.header}>
          <TouchableOpacity style={[styles.backBtn, { backgroundColor: C.surfaceAlt }]} onPress={() => router.back()}>
            <ChevronLeft size={22} color={C.text} />
          </TouchableOpacity>
          <Text style={[styles.headerTitle, { color: C.text }]}>Your Plan</Text>
        </View>

        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}>
          {/* Hero */}
          <View style={styles.hero}>
            <View style={styles.heroIcon}>
              <Zap size={28} color="#FFFFFF" />
            </View>
            <Text style={styles.heroTitle}>{isPremium ? 'Standard is active' : 'SAT Ecosystem Standard'}</Text>
            <Text style={styles.heroSub}>
              {isPremium
                ? 'Every lesson is unlocked, in the app and on the website.'
                : 'Learn the whole SAT course at your own pace.'}
            </Text>
          </View>

          {/* Perks */}
          <View style={[styles.card, { backgroundColor: C.surface, borderColor: C.border }]}>
            {PERKS.map(({ icon: Icon, text }) => (
              <View key={text} style={styles.perkRow}>
                <View style={[styles.perkIcon, { backgroundColor: C.accentSoft }]}>
                  <Icon size={16} color={C.accent} />
                </View>
                <Text style={[styles.perkText, { color: C.text }]}>{text}</Text>
                {isPremium && <Check size={16} color="#10B981" />}
              </View>
            ))}
          </View>

          {isPremium ? (
            purchasesAvailable() && (
              <TouchableOpacity style={styles.linkBtn} onPress={() => openManageSubscriptions().catch(() => {})}>
                <Text style={[styles.linkText, { color: C.accent }]}>Manage subscription in {storeName}</Text>
              </TouchableOpacity>
            )
          ) : (
            <>
              {/* Price + buy */}
              {loading ? (
                <ActivityIndicator color={C.accent} style={{ marginVertical: 24 }} />
              ) : pkg ? (
                <View style={[styles.priceCard, { backgroundColor: C.surface, borderColor: C.accent }]}>
                  <Text style={[styles.priceLabel, { color: C.textSub }]}>Standard · monthly</Text>
                  <Text style={[styles.price, { color: C.text }]}>
                    {pkg.product.priceString}
                    <Text style={[styles.pricePer, { color: C.textSub }]}> / {periodLabel(pkg)}</Text>
                  </Text>
                  {pkg.product.introPrice && (
                    <Text style={styles.intro}>
                      First {pkg.product.introPrice.periodNumberOfUnits}{' '}
                      {pkg.product.introPrice.periodUnit.toLowerCase()}
                      {pkg.product.introPrice.periodNumberOfUnits > 1 ? 's' : ''}:{' '}
                      {pkg.product.introPrice.price === 0 ? 'free' : pkg.product.introPrice.priceString}
                    </Text>
                  )}
                </View>
              ) : (
                <View style={[styles.card, { backgroundColor: C.surface, borderColor: C.border }]}>
                  <Text style={[styles.unavailable, { color: C.textSub }]}>
                    Subscriptions aren't available right now. Please try again later.
                  </Text>
                </View>
              )}

              <TouchableOpacity
                style={[styles.buyBtn, (!pkg || busy !== null) && styles.buyBtnDisabled]}
                onPress={subscribe}
                disabled={!pkg || busy !== null}
                activeOpacity={0.85}
              >
                {busy === 'buy'
                  ? <ActivityIndicator color="#FFFFFF" />
                  : <Text style={styles.buyText}>Subscribe</Text>}
              </TouchableOpacity>

              <TouchableOpacity style={styles.linkBtn} onPress={restore} disabled={busy !== null || !purchasesAvailable()}>
                {busy === 'restore'
                  ? <ActivityIndicator color={C.accent} />
                  : <Text style={[styles.linkText, { color: C.accent }]}>Restore purchases</Text>}
              </TouchableOpacity>

              {/* Required auto-renew disclosure (App Store 3.1.2, Google Play subscriptions policy) */}
              <Text style={[styles.legal, { color: C.textMuted }]}>
                Payment is charged to your {storeName} account. The subscription renews automatically
                each {pkg ? periodLabel(pkg) : 'month'} unless cancelled at least 24 hours before the
                end of the current period. Manage or cancel it any time in your {storeName} account
                settings.
              </Text>
            </>
          )}

          <View style={styles.legalLinks}>
            {Platform.OS === 'ios' && (
              <TouchableOpacity onPress={() => Linking.openURL(TERMS_URL)}>
                <Text style={[styles.legalLink, { color: C.textSub }]}>Terms of Use</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity onPress={() => Linking.openURL(PRIVACY_URL)}>
              <Text style={[styles.legalLink, { color: C.textSub }]}>Privacy Policy</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  outer: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  backBtn: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { fontSize: 18, fontWeight: '800' },
  content: { paddingHorizontal: 20, gap: 16 },

  hero: { backgroundColor: '#2563EB', borderRadius: 22, padding: 24, alignItems: 'center' },
  heroIcon: {
    width: 56, height: 56, borderRadius: 18, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.18)', marginBottom: 12,
  },
  heroTitle: { color: '#FFFFFF', fontSize: 22, fontWeight: '900', textAlign: 'center' },
  heroSub: { color: 'rgba(255,255,255,0.85)', fontSize: 14, marginTop: 6, textAlign: 'center' },

  card: { borderRadius: 18, borderWidth: 1, padding: 16, gap: 14 },
  perkRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  perkIcon: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  perkText: { flex: 1, fontSize: 15, fontWeight: '600' },

  priceCard: { borderRadius: 18, borderWidth: 2, padding: 18, alignItems: 'center' },
  priceLabel: { fontSize: 13, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  price: { fontSize: 30, fontWeight: '900', marginTop: 6 },
  pricePer: { fontSize: 16, fontWeight: '600' },
  intro: { color: '#059669', fontSize: 13, fontWeight: '700', marginTop: 6 },
  unavailable: { fontSize: 14, textAlign: 'center' },

  buyBtn: {
    backgroundColor: '#2563EB', borderRadius: 16, paddingVertical: 16, alignItems: 'center',
    shadowColor: '#2563EB', shadowOpacity: 0.3, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 4,
  },
  buyBtnDisabled: { opacity: 0.5 },
  buyText: { color: '#FFFFFF', fontSize: 17, fontWeight: '800' },
  linkBtn: { alignItems: 'center', paddingVertical: 8 },
  linkText: { fontSize: 15, fontWeight: '700' },
  legal: { fontSize: 11, lineHeight: 16, textAlign: 'center' },
  legalLinks: { flexDirection: 'row', justifyContent: 'center', gap: 20, marginTop: 4 },
  legalLink: { fontSize: 12, fontWeight: '600', textDecorationLine: 'underline' },
});

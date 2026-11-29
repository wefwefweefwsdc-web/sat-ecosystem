import { useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  KeyboardAvoidingView, Platform, Alert, ScrollView, ActivityIndicator, Linking,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { authService } from '../../services/auth';
import { useAuthStore } from '../../store/auth';

const PRIVACY_URL = 'https://satecosystem.uz/privacy';

/** Same as the Profile row: the in-app browser, and the system browser only if that fails. */
async function openPrivacyPolicy() {
  try {
    await WebBrowser.openBrowserAsync(PRIVACY_URL);
  } catch {
    Linking.openURL(PRIVACY_URL).catch(() => {});
  }
}

// The server's password rules (packages/contracts/src/auth.ts), checked before the request
// so a weak password is explained at once. The server still decides.
function passwordProblem(p: string): string | null {
  if (p.length < 8) return 'Password must be at least 8 characters';
  if (p.length > 72) return 'Password must be at most 72 characters';
  if (!/[A-Z]/.test(p)) return 'Password must contain at least one uppercase letter';
  if (!/[a-z]/.test(p)) return 'Password must contain at least one lowercase letter';
  if (!/[0-9]/.test(p)) return 'Password must contain at least one digit';
  return null;
}

export default function RegisterScreen() {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const setAuth = useAuthStore(s => s.setAuth);
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const handleRegister = async () => {
    if (!fullName.trim() || !email.trim() || !password.trim()) {
      Alert.alert('Error', 'Name, email and password are required');
      return;
    }
    const pwProblem = passwordProblem(password);
    if (pwProblem) {
      Alert.alert('Error', pwProblem);
      return;
    }
    setLoading(true);
    try {
      await authService.register({
        full_name: fullName.trim(),
        email: email.trim(),
        password,
        ...(phone.trim() ? { phone: phone.trim() } : {}),
      });
      const loginData = await authService.login(email.trim(), password);
      const user = await authService.me(loginData.access_token);
      await setAuth(user, loginData.access_token, loginData.refresh_token ?? undefined);
      router.replace('/(student)/courses');
    } catch (err: any) {
      const detail = err?.response?.data?.detail;
      let msg: string;
      if (!err?.response) {
        msg = `Cannot reach server. Check your internet.\n(${err?.message ?? 'Network error'})`;
      } else if (Array.isArray(detail)) {
        msg = detail.map((e: any) => e.msg ?? String(e)).join('\n');
      } else if (typeof detail === 'string') {
        msg = detail;
      } else {
        msg = `Registration failed (HTTP ${err?.response?.status ?? 'unknown'})`;
      }
      Alert.alert('Error', msg);
    } finally {
      setLoading(false);
    }
  };

  const FIELDS = [
    { label: 'Full Name', value: fullName, set: setFullName, placeholder: 'Alex Johnson', caps: 'words' as const },
    { label: 'Email', value: email, set: setEmail, placeholder: 'you@example.com', keyboard: 'email-address' as const, caps: 'none' as const },
    { label: 'Phone (optional)', value: phone, set: setPhone, placeholder: '+998 90 123 4567', keyboard: 'phone-pad' as const, caps: 'none' as const },
    { label: 'Password', value: password, set: setPassword, placeholder: '••••••••', secure: true, caps: 'none' as const,
      hint: 'At least 8 characters, with an uppercase letter, a lowercase letter and a number.' },
  ];

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.flex}>
      <ScrollView
        contentContainerStyle={[styles.container, { paddingTop: insets.top + 48, paddingBottom: insets.bottom + 32 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.brand}>Islomxon Saidov</Text>
          <Text style={styles.title}>Create account</Text>
          <Text style={styles.sub}>Fill in your details to get started</Text>
        </View>

        {/* Fields */}
        <View style={styles.fields}>
          {FIELDS.map(f => (
            <View key={f.label} style={styles.field}>
              <Text style={styles.label}>{f.label}</Text>
              <TextInput
                style={styles.input}
                value={f.value}
                onChangeText={f.set}
                placeholder={f.placeholder}
                placeholderTextColor="#94A3B8"
                secureTextEntry={f.secure}
                keyboardType={f.keyboard}
                autoCapitalize={f.caps}
              />
              {f.hint ? <Text style={styles.hint}>{f.hint}</Text> : null}
            </View>
          ))}
        </View>

        <TouchableOpacity
          style={[styles.btn, loading && styles.btnDisabled]}
          onPress={handleRegister}
          disabled={loading}
          activeOpacity={0.85}
        >
          {loading
            ? <ActivityIndicator color="#fff" />
            : <Text style={styles.btnText}>Create Account</Text>}
        </TouchableOpacity>

        <Text style={[styles.footerText, styles.legal]}>
          By creating an account, you agree to our{' '}
          <Text style={styles.footerLink} onPress={openPrivacyPolicy} accessibilityRole="link">
            Privacy Policy
          </Text>
          .
        </Text>

        <TouchableOpacity onPress={() => router.back()} style={styles.footer}>
          <Text style={styles.footerText}>
            Already have an account?{' '}
            <Text style={styles.footerLink}>Sign In</Text>
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: '#fff' },
  container: { flexGrow: 1, paddingHorizontal: 28 },

  header: { marginBottom: 36 },
  brand: { fontSize: 13, fontWeight: '600', color: '#2563EB', letterSpacing: 0.5, marginBottom: 20 },
  title: { fontSize: 32, fontWeight: '800', color: '#0F172A', marginBottom: 8 },
  sub: { fontSize: 15, color: '#64748B' },

  fields: { gap: 18, marginBottom: 28 },
  field: { gap: 8 },
  label: { fontSize: 13, fontWeight: '600', color: '#374151' },
  hint: { fontSize: 12, color: '#64748B', lineHeight: 17 },
  input: {
    height: 52, borderWidth: 1.5, borderColor: '#E2E8F0', borderRadius: 14,
    paddingHorizontal: 16, fontSize: 15, color: '#0F172A', backgroundColor: '#FAFAFA',
  },

  btn: {
    height: 54, borderRadius: 16, backgroundColor: '#2563EB',
    alignItems: 'center', justifyContent: 'center',
  },
  btnDisabled: { opacity: 0.6 },
  btnText: { color: '#fff', fontSize: 16, fontWeight: '700' },

  legal: { marginTop: 16, textAlign: 'center', lineHeight: 20 },

  footer: { alignItems: 'center', marginTop: 24 },
  footerText: { color: '#64748B', fontSize: 14 },
  footerLink: { color: '#2563EB', fontWeight: '700' },
});

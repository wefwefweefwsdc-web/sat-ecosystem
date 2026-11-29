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

const FORGOT_PASSWORD_URL = 'https://satecosystem.uz/forgot-password';

/** The reset flow lives on the website: the in-app browser, and the system browser only if that fails. */
async function openForgotPassword() {
  try {
    await WebBrowser.openBrowserAsync(FORGOT_PASSWORD_URL);
  } catch {
    Linking.openURL(FORGOT_PASSWORD_URL).catch(() => {});
  }
}

export default function LoginScreen() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const setAuth = useAuthStore(s => s.setAuth);
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const handleLogin = async () => {
    if (!email.trim() || !password.trim()) {
      Alert.alert('Error', 'Please fill in all fields');
      return;
    }
    setLoading(true);
    try {
      const data = await authService.login(email.trim(), password);
      const user = await authService.me(data.access_token);
      await setAuth(user, data.access_token, data.refresh_token ?? undefined);
      if (user.role === 'admin' || user.role === 'teacher') {
        router.replace('/(admin)/students');
      } else {
        router.replace('/(student)/courses');
      }
    } catch (err: any) {
      const detail = err?.response?.data?.detail;
      let msg: string;
      if (!err?.response) {
        msg = `Cannot reach server. Check your internet.\n(${err?.message ?? 'Network error'})`;
      } else if (err.response.status === 401) {
        msg = 'Invalid email or password';
      } else if (Array.isArray(detail)) {
        msg = detail.map((e: any) => e.msg ?? String(e)).join('\n');
      } else if (typeof detail === 'string') {
        msg = detail;
      } else {
        msg = `Login failed (HTTP ${err?.response?.status ?? 'unknown'})`;
      }
      Alert.alert('Login failed', msg);
    } finally {
      setLoading(false);
    }
  };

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
          <Text style={styles.title}>Sign in</Text>
          <Text style={styles.sub}>Enter your credentials to continue</Text>
        </View>

        {/* Fields */}
        <View style={styles.fields}>
          <View style={styles.field}>
            <Text style={styles.label}>Email</Text>
            <TextInput
              style={styles.input}
              value={email}
              onChangeText={setEmail}
              placeholder="you@example.com"
              placeholderTextColor="#94A3B8"
              autoCapitalize="none"
              keyboardType="email-address"
              autoComplete="email"
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>Password</Text>
            <TextInput
              style={styles.input}
              value={password}
              onChangeText={setPassword}
              placeholder="••••••••"
              placeholderTextColor="#94A3B8"
              secureTextEntry
              onSubmitEditing={handleLogin}
            />
            <TouchableOpacity
              onPress={openForgotPassword}
              style={styles.forgot}
              hitSlop={8}
              accessibilityRole="link"
            >
              <Text style={styles.forgotText}>Forgot password?</Text>
            </TouchableOpacity>
          </View>
        </View>

        <TouchableOpacity
          style={[styles.btn, loading && styles.btnDisabled]}
          onPress={handleLogin}
          disabled={loading}
          activeOpacity={0.85}
        >
          {loading
            ? <ActivityIndicator color="#fff" />
            : <Text style={styles.btnText}>Sign In</Text>}
        </TouchableOpacity>

        <TouchableOpacity onPress={() => router.push('/(auth)/register')} style={styles.footer}>
          <Text style={styles.footerText}>
            No account?{' '}
            <Text style={styles.footerLink}>Create one</Text>
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: '#fff' },
  container: { flexGrow: 1, paddingHorizontal: 28 },

  header: { marginBottom: 40 },
  brand: { fontSize: 13, fontWeight: '600', color: '#2563EB', letterSpacing: 0.5, marginBottom: 20 },
  title: { fontSize: 32, fontWeight: '800', color: '#0F172A', marginBottom: 8 },
  sub: { fontSize: 15, color: '#64748B' },

  fields: { gap: 20, marginBottom: 28 },
  field: { gap: 8 },
  label: { fontSize: 13, fontWeight: '600', color: '#374151' },
  input: {
    height: 52, borderWidth: 1.5, borderColor: '#E2E8F0', borderRadius: 14,
    paddingHorizontal: 16, fontSize: 15, color: '#0F172A', backgroundColor: '#FAFAFA',
  },
  forgot: { alignSelf: 'flex-end' },
  forgotText: { color: '#2563EB', fontSize: 13, fontWeight: '600' },

  btn: {
    height: 54, borderRadius: 16, backgroundColor: '#2563EB',
    alignItems: 'center', justifyContent: 'center',
  },
  btnDisabled: { opacity: 0.6 },
  btnText: { color: '#fff', fontSize: 16, fontWeight: '700' },

  footer: { alignItems: 'center', marginTop: 24 },
  footerText: { color: '#64748B', fontSize: 14 },
  footerLink: { color: '#2563EB', fontWeight: '700' },
});

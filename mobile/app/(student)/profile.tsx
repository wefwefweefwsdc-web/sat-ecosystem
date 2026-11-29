import { TelegramConnect } from '../../components/TelegramConnect';
import { openWebsite } from '../../lib/website';
import { useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet, Alert, Switch,
  Modal, TextInput, KeyboardAvoidingView, Platform, ActivityIndicator, Linking,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import {
  User, Lock, Shield, FileText, Info, HelpCircle, LogOut, ChevronRight, X, Eye, EyeOff,
  Zap, GraduationCap, Sun, Moon, Trash2, AlertTriangle,
} from 'lucide-react-native';
import { usePlan, PLAN_META, PLANS_VISIBLE } from '../../lib/plan';
import { useAuthStore } from '../../store/auth';
import { authService } from '../../services/auth';
import api from '../../lib/axios';
import { useColors } from '../../lib/useColors';
import { useThemeStore } from '../../store/theme';

const PRIVACY_URL = 'https://satecosystem.uz/privacy';
const FORGOT_PASSWORD_URL = 'https://satecosystem.uz/forgot-password';

/** The policy opens in the in-app browser; the system browser is only the fallback. */
async function openPrivacyPolicy() {
  try {
    await WebBrowser.openBrowserAsync(PRIVACY_URL);
  } catch {
    Linking.openURL(PRIVACY_URL).catch(() => {});
  }
}

/** The password reset lives on the website, same as the sign-in screen's link. */
async function openForgotPassword() {
  try {
    await WebBrowser.openBrowserAsync(FORGOT_PASSWORD_URL);
  } catch {
    Linking.openURL(FORGOT_PASSWORD_URL).catch(() => {});
  }
}

interface RowProps {
  icon: any;
  iconColor?: string;
  title: string;
  subtitle: string;
  onPress?: () => void;
  right?: React.ReactNode;
  isLast?: boolean;
}

function Row({ icon: Icon, iconColor = '#2563EB', title, subtitle, onPress, right, isLast }: RowProps) {
  const C = useColors();
  return (
    <>
      <TouchableOpacity
        style={styles.row}
        onPress={onPress}
        activeOpacity={onPress ? 0.65 : 1}
      >
        <View style={[styles.rowIconWrap, { backgroundColor: iconColor + '18' }]}>
          <Icon size={18} color={iconColor} />
        </View>
        <View style={styles.rowBody}>
          <Text style={[styles.rowTitle, { color: iconColor === '#EF4444' ? '#EF4444' : C.text }]}>
            {title}
          </Text>
          <Text style={[styles.rowSub, { color: C.textMuted }]}>{subtitle}</Text>
        </View>
        {right ?? <ChevronRight size={17} color={C.textMuted} />}
      </TouchableOpacity>
      {!isLast && <View style={[styles.divider, { backgroundColor: C.border }]} />}
    </>
  );
}

// ── Edit Profile Modal ──────────────────────────────────────────────────────
function EditProfileModal({
  visible, onClose, initialName, onSaved,
}: {
  visible: boolean; onClose: () => void; initialName: string; onSaved: (name: string) => void;
}) {
  const C = useColors();
  const [name, setName] = useState(initialName);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      await api.patch('/users/me', { full_name: trimmed });
      onSaved(trimmed);
      onClose();
    } catch {
      Alert.alert('Error', 'Could not update profile. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.modalOverlay}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <TouchableOpacity style={styles.modalBackdrop} activeOpacity={1} onPress={onClose} />
        <View style={[styles.modalSheet, { backgroundColor: C.surface }]}>
          <View style={[styles.modalHandle, { backgroundColor: C.border }]} />
          <View style={[styles.modalHeader, { borderBottomColor: C.border }]}>
            <Text style={[styles.modalTitle, { color: C.text }]}>Edit Profile</Text>
            <TouchableOpacity onPress={onClose} style={[styles.modalClose, { backgroundColor: C.surfaceAlt }]}>
              <X size={18} color={C.textSub} />
            </TouchableOpacity>
          </View>

          <View style={styles.fieldGroup}>
            <Text style={[styles.fieldLabel, { color: C.textSub }]}>Full Name</Text>
            <TextInput
              style={[styles.fieldInput, { backgroundColor: C.surfaceAlt, borderColor: C.border, color: C.text }]}
              value={name}
              onChangeText={setName}
              placeholder="Your full name"
              placeholderTextColor={C.textMuted}
              autoCapitalize="words"
              returnKeyType="done"
              onSubmitEditing={save}
            />
          </View>

          <TouchableOpacity
            style={[styles.saveBtn, (!name.trim() || saving) && styles.saveBtnDisabled]}
            onPress={save}
            disabled={!name.trim() || saving}
            activeOpacity={0.85}
          >
            {saving
              ? <ActivityIndicator size="small" color="#fff" />
              : <Text style={styles.saveBtnText}>Save Changes</Text>}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ── Change Password Modal ───────────────────────────────────────────────────
function ChangePasswordModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const C = useColors();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNext, setShowNext] = useState(false);
  const [saving, setSaving] = useState(false);

  const reset = () => { setCurrent(''); setNext(''); setConfirm(''); };

  const save = async () => {
    if (next.length < 8) { Alert.alert('Too short', 'Password must be at least 8 characters.'); return; }
    if (next !== confirm) { Alert.alert('Mismatch', 'New passwords do not match.'); return; }
    setSaving(true);
    try {
      await api.post('/auth/change-password', { current_password: current, new_password: next });
      Alert.alert('Success', 'Password changed successfully.');
      reset();
      onClose();
    } catch (e: any) {
      Alert.alert('Error', e?.response?.data?.detail ?? 'Failed to change password.');
    } finally {
      setSaving(false);
    }
  };

  const canSave = current.length > 0 && next.length >= 8 && confirm.length > 0;
  const inputStyle = [styles.fieldInput, { backgroundColor: C.surfaceAlt, borderColor: C.border, color: C.text }];

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.modalOverlay}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <TouchableOpacity style={styles.modalBackdrop} activeOpacity={1} onPress={onClose} />
        <View style={[styles.modalSheet, { backgroundColor: C.surface }]}>
          <View style={[styles.modalHandle, { backgroundColor: C.border }]} />
          <View style={[styles.modalHeader, { borderBottomColor: C.border }]}>
            <Text style={[styles.modalTitle, { color: C.text }]}>Change Password</Text>
            <TouchableOpacity onPress={onClose} style={[styles.modalClose, { backgroundColor: C.surfaceAlt }]}>
              <X size={18} color={C.textSub} />
            </TouchableOpacity>
          </View>

          <View style={styles.fieldGroup}>
            <Text style={[styles.fieldLabel, { color: C.textSub }]}>Current Password</Text>
            <View style={styles.pwRow}>
              <TextInput
                style={[inputStyle, { flex: 1 }]}
                value={current}
                onChangeText={setCurrent}
                placeholder="Current password"
                placeholderTextColor={C.textMuted}
                secureTextEntry={!showCurrent}
                autoCapitalize="none"
              />
              <TouchableOpacity
                onPress={() => setShowCurrent(v => !v)}
                style={[styles.eyeBtn, { backgroundColor: C.surfaceAlt, borderColor: C.border }]}
              >
                {showCurrent
                  ? <EyeOff size={18} color={C.textSub} />
                  : <Eye size={18} color={C.textSub} />}
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.fieldGroup}>
            <Text style={[styles.fieldLabel, { color: C.textSub }]}>New Password</Text>
            <View style={styles.pwRow}>
              <TextInput
                style={[inputStyle, { flex: 1 }]}
                value={next}
                onChangeText={setNext}
                placeholder="Min. 8 characters"
                placeholderTextColor={C.textMuted}
                secureTextEntry={!showNext}
                autoCapitalize="none"
              />
              <TouchableOpacity
                onPress={() => setShowNext(v => !v)}
                style={[styles.eyeBtn, { backgroundColor: C.surfaceAlt, borderColor: C.border }]}
              >
                {showNext
                  ? <EyeOff size={18} color={C.textSub} />
                  : <Eye size={18} color={C.textSub} />}
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.fieldGroup}>
            <Text style={[styles.fieldLabel, { color: C.textSub }]}>Confirm New Password</Text>
            <TextInput
              style={inputStyle}
              value={confirm}
              onChangeText={setConfirm}
              placeholder="Repeat new password"
              placeholderTextColor={C.textMuted}
              secureTextEntry
              autoCapitalize="none"
              returnKeyType="done"
              onSubmitEditing={save}
            />
          </View>

          <TouchableOpacity
            style={[styles.saveBtn, (!canSave || saving) && styles.saveBtnDisabled]}
            onPress={save}
            disabled={!canSave || saving}
            activeOpacity={0.85}
          >
            {saving
              ? <ActivityIndicator size="small" color="#fff" />
              : <Text style={styles.saveBtnText}>Update Password</Text>}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// -- Delete Account Modal ---------------------------------------------------
/**
 * Required of any app that lets you make an account: App Store guideline 5.1.1(v) says closing
 * one has to be possible from inside the app, not by writing to support.
 *
 * Two things stand between a tap and a gone account, and both are deliberate. The password is
 * asked for again because a bearer token is enough to USE the account but should not be enough
 * to end it -- an unlocked phone left on a desk is the case this is for. And the final confirm
 * spells out what goes, because the server really does DELETE the row: scores, practice history
 * and any paid access leave with it, and there is nothing left to restore from.
 */
function DeleteAccountModal({
  visible, onClose, onDeleted,
}: {
  visible: boolean; onClose: () => void; onDeleted: () => void;
}) {
  const C = useColors();
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);

  const close = () => { setPassword(''); setShow(false); onClose(); };

  const run = async () => {
    setBusy(true);
    try {
      await authService.deleteAccount(password);
      setPassword('');
      onDeleted();
    } catch (e: any) {
      Alert.alert(
        'Could not delete account',
        e?.response?.data?.detail ?? 'Something went wrong. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  const confirm = () => {
    Alert.alert(
      'Delete your account?',
      'This cannot be undone, and nothing can be restored afterwards.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete forever', style: 'destructive', onPress: run },
      ],
    );
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <KeyboardAvoidingView
        style={styles.modalOverlay}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <TouchableOpacity style={styles.modalBackdrop} activeOpacity={1} onPress={close} />
        <View style={[styles.modalSheet, { backgroundColor: C.surface }]}>
          <View style={[styles.modalHandle, { backgroundColor: C.border }]} />
          <View style={[styles.modalHeader, { borderBottomColor: C.border }]}>
            <Text style={[styles.modalTitle, { color: C.text }]}>Delete Account</Text>
            <TouchableOpacity onPress={close} style={[styles.modalClose, { backgroundColor: C.surfaceAlt }]}>
              <X size={18} color={C.textSub} />
            </TouchableOpacity>
          </View>

          <View style={[styles.warnBox, { borderColor: '#EF444455', backgroundColor: '#EF444412' }]}>
            <View style={styles.warnHead}>
              <AlertTriangle size={17} color="#EF4444" />
              <Text style={styles.warnTitle}>This cannot be undone</Text>
            </View>
            <Text style={[styles.warnItem, { color: C.textSub }]}>
              Deleting removes your account and personal data: your profile, your test scores and
              practice history, your course progress and vocabulary streaks, and any access your
              account has. Records of payments may be kept for bookkeeping. Nothing can be brought
              back.
            </Text>
            <Text style={[styles.warnItem, { color: C.textSub }]}>
              Deleting your account does not cancel a Standard subscription. Cancel it first in your{' '}
              {Platform.OS === 'ios' ? 'App Store' : 'Google Play'} account settings, or it keeps renewing.
            </Text>
            <Text style={[styles.warnItem, { color: C.textSub }]}>
              If you only want to stop using the app for a while, log out instead.
            </Text>
          </View>

          <View style={styles.fieldGroup}>
            <Text style={[styles.fieldLabel, { color: C.textSub }]}>Confirm your password</Text>
            <View style={styles.pwRow}>
              <TextInput
                style={[styles.fieldInput, { flex: 1, backgroundColor: C.surfaceAlt, borderColor: C.border, color: C.text }]}
                value={password}
                onChangeText={setPassword}
                placeholder="Your password"
                placeholderTextColor={C.textMuted}
                secureTextEntry={!show}
                autoCapitalize="none"
                returnKeyType="done"
              />
              <TouchableOpacity
                onPress={() => setShow(v => !v)}
                style={[styles.eyeBtn, { backgroundColor: C.surfaceAlt, borderColor: C.border }]}
              >
                {show ? <EyeOff size={18} color={C.textSub} /> : <Eye size={18} color={C.textSub} />}
              </TouchableOpacity>
            </View>
          </View>

          <TouchableOpacity
            style={[styles.dangerBtn, (!password || busy) && styles.saveBtnDisabled]}
            onPress={confirm}
            disabled={!password || busy}
            activeOpacity={0.85}
          >
            {busy
              ? <ActivityIndicator size="small" color="#fff" />
              : <Text style={styles.saveBtnText}>Delete My Account</Text>}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ── Info Modal ─────────────────────────────────────────────────────────────
function InfoModal({
  visible, onClose, title, children,
}: {
  visible: boolean; onClose: () => void; title: string; children: React.ReactNode;
}) {
  const C = useColors();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalOverlay}>
        <TouchableOpacity style={styles.modalBackdrop} activeOpacity={1} onPress={onClose} />
        <View style={[styles.modalSheet, { backgroundColor: C.surface, maxHeight: '80%' }]}>
          <View style={[styles.modalHandle, { backgroundColor: C.border }]} />
          <View style={[styles.modalHeader, { borderBottomColor: C.border }]}>
            <Text style={[styles.modalTitle, { color: C.text }]}>{title}</Text>
            <TouchableOpacity onPress={onClose} style={[styles.modalClose, { backgroundColor: C.surfaceAlt }]}>
              <X size={18} color={C.textSub} />
            </TouchableOpacity>
          </View>
          <ScrollView style={{ paddingHorizontal: 20 }} showsVerticalScrollIndicator={false}>
            {children}
            <View style={{ height: 32 }} />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

// ── Main Screen ─────────────────────────────────────────────────────────────
export default function ProfileScreen() {
  const { user, setAuth, logout } = useAuthStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const plan = usePlan();
  const planMeta = PLAN_META[plan];
  const C = useColors();
  const { isDark, toggle: toggleTheme } = useThemeStore();

  const [editOpen, setEditOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const [termsOpen, setTermsOpen] = useState(false);
  const [faqOpen, setFaqOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const initials = user?.full_name
    ? user.full_name.split(' ').map((n: string) => n[0]).join('').toUpperCase().slice(0, 2)
    : 'S';

  const handleLogout = () => {
    Alert.alert('Log Out', 'Are you sure you want to log out?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Log Out', style: 'destructive',
        onPress: async () => {
          try { await authService.logout(); } catch {}
          await logout();
          router.replace('/(auth)/login');
        },
      },
    ]);
  };

  const handleAbout = () => {
    Alert.alert(
      'About SAT Islomxon',
      'Version 1.0\n\nSAT prep with video lessons, courses and vocabulary practice. Built to help students achieve their target score.\n\nContact: @satislomxon on Telegram\n\nSAT® is a trademark registered by the College Board, which is not affiliated with, and does not endorse, this app.',
      [{ text: 'OK' }],
    );
  };

  return (
    <>
      <ScrollView
        style={[styles.container, { backgroundColor: C.bg }]}
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 12 }]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.pageTitle, { color: C.text }]}>Profile</Text>

        {/* User card */}
        <View style={[styles.userCard, { backgroundColor: C.surface, shadowColor: C.text }]}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{initials}</Text>
          </View>
          <View style={styles.userInfo}>
            <Text style={[styles.userName, { color: C.text }]}>{user?.full_name ?? 'Student'}</Text>
            <Text style={[styles.userEmail, { color: C.textSub }]}>{user?.email}</Text>
          </View>
          {PLANS_VISIBLE && (
            <View
              style={[
                styles.planBadge,
                { backgroundColor: planMeta.color + '18', borderColor: planMeta.color + '40' },
              ]}
            >
              <Text style={[styles.planBadgeText, { color: planMeta.color }]}>{planMeta.label}</Text>
            </View>
          )}
        </View>

        {/* Plan card -- the tier and the way to the paywall; the price lives there, from the store */}
        {PLANS_VISIBLE && (
          <TouchableOpacity
            style={[
              styles.planCard,
              { backgroundColor: C.surface, borderColor: C.border },
              plan !== 'free' && { backgroundColor: C.accentSoft, borderColor: C.accent + '40' },
            ]}
            onPress={() => router.push('/(student)/plans')}
            activeOpacity={0.85}
          >
            <View style={styles.planCardLeft}>
              {plan === 'teacher'
                ? <GraduationCap size={20} color="#7C3AED" />
                : plan === 'student'
                ? <Zap size={20} color="#2563EB" />
                : <Zap size={20} color={C.textSub} />}
              <View>
                <Text style={[styles.planCardTitle, { color: C.text }]}>
                  {planMeta.label} Plan
                </Text>
                <Text style={[styles.planCardSub, { color: C.textSub }]}>
                  {plan === 'free' ? 'Get Standard to unlock every lesson' : 'All lessons unlocked'}
                </Text>
              </View>
            </View>
            <ChevronRight size={18} color={planMeta.color} />
          </TouchableOpacity>
        )}

        {/* General section */}
        <Text style={[styles.sectionLabel, { color: C.textMuted }]}>General</Text>
        <View style={[styles.card, { backgroundColor: C.surface, shadowColor: C.text }]}>
          <Row
            icon={User}
            title="Edit Profile"
            subtitle="Change your name and account info"
            onPress={() => setEditOpen(true)}
          />
          <Row
            icon={Lock}
            title="Change Password"
            subtitle="Update and strengthen account security"
            onPress={() => setPwOpen(true)}
          />
          <Row
            icon={Shield}
            title="Terms of Use"
            subtitle="Read our terms and conditions"
            onPress={() => setTermsOpen(true)}
          />
          <Row
            icon={FileText}
            title="Privacy Policy"
            subtitle="How we collect and use your data"
            onPress={openPrivacyPolicy}
          />
          <Row
            icon={Info}
            title="About App"
            subtitle="SAT Prep platform information"
            onPress={handleAbout}
            isLast
          />
        </View>

        {/* Preferences section */}
        <TelegramConnect />
        <View style={{height:20}} />
        <Text style={[styles.sectionLabel, { color: C.textMuted }]}>Preferences</Text>
        <View style={[styles.card, { backgroundColor: C.surface, shadowColor: C.text }]}>
          {/* Dark mode toggle */}
          <Row
            icon={isDark ? Moon : Sun}
            iconColor={isDark ? '#818CF8' : '#F59E0B'}
            title="Dark Mode"
            subtitle={isDark ? 'Currently using dark theme' : 'Currently using light theme'}
            right={
              <Switch
                value={isDark}
                onValueChange={toggleTheme}
                trackColor={{ false: '#E2E8F0', true: '#4F46E5' }}
                thumbColor="#fff"
                ios_backgroundColor="#E2E8F0"
              />
            }
          />
          <Row icon={GraduationCap} title="Full study website" subtitle="Mock exams, longer practice and your dashboard" onPress={() => void openWebsite()} />
          <Row
            icon={HelpCircle}
            title="FAQ"
            subtitle="Get answers to common questions"
            onPress={() => setFaqOpen(true)}
          />
          <Row
            icon={LogOut}
            iconColor="#EF4444"
            title="Log Out"
            subtitle="Securely log out of account"
            onPress={handleLogout}
          />
          <Row
            icon={Trash2}
            iconColor="#EF4444"
            title="Delete Account"
            subtitle="Permanently remove your account and data"
            onPress={() => setDeleteOpen(true)}
            isLast
          />
        </View>
      </ScrollView>

      <EditProfileModal
        visible={editOpen}
        onClose={() => setEditOpen(false)}
        initialName={user?.full_name ?? ''}
        onSaved={(name) => {
          const token = useAuthStore.getState().token;
          if (user && token) setAuth({ ...user, full_name: name }, token);
        }}
      />

      <ChangePasswordModal visible={pwOpen} onClose={() => setPwOpen(false)} />

      <DeleteAccountModal
        visible={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onDeleted={async () => {
          // The account is already gone server-side, so there is no session left to revoke --
          // just drop what is on the device and leave.
          setDeleteOpen(false);
          await logout();
          router.replace('/(auth)/login');
          Alert.alert('Account deleted', 'Your account and personal data have been removed.');
        }}
      />

      <InfoModal visible={termsOpen} onClose={() => setTermsOpen(false)} title="Terms of Use">
        <Text style={[styles.infoText, { color: C.textSub }]}>
          <Text style={[styles.infoBold, { color: C.text }]}>1. Acceptance{'\n'}</Text>
          By using this app you agree to these terms. If you do not agree, please stop using the app.{'\n\n'}
          <Text style={[styles.infoBold, { color: C.text }]}>2. Educational Use{'\n'}</Text>
          This app is for personal educational use only. Do not share your account or your sign-in details with anyone.{'\n\n'}
          <Text style={[styles.infoBold, { color: C.text }]}>3. Content{'\n'}</Text>
          Lessons, videos and practice questions belong to SAT Islomxon or to their respective owners. Use them only for your own study; do not copy, share or sell them.{'\n\n'}
          <Text style={[styles.infoBold, { color: C.text }]}>4. Account Security{'\n'}</Text>
          You are responsible for maintaining the confidentiality of your account. Contact support if you suspect unauthorized access.{'\n\n'}
          <Text style={[styles.infoBold, { color: C.text }]}>5. Contact{'\n'}</Text>
          For questions, reach us via Telegram: @satislomxon
        </Text>
      </InfoModal>

      <InfoModal visible={faqOpen} onClose={() => setFaqOpen(false)} title="FAQ">
        <Text style={[styles.infoText, { color: C.textSub }]}>
          <Text style={[styles.infoBold, { color: C.text }]}>Q: How do I start a course?{'\n'}</Text>
          Tap the Home tab and select any course card. The first lessons are free; Standard unlocks the rest.{'\n\n'}
          <Text style={[styles.infoBold, { color: C.text }]}>Q: How do I cancel Standard?{'\n'}</Text>
          Open Profile → Your Plan → Manage subscription, or your {Platform.OS === 'ios' ? 'App Store' : 'Google Play'} account settings. You keep access until the end of the period you paid for.{'\n\n'}
          <Text style={[styles.infoBold, { color: C.text }]}>Q: How do I order a SAT book?{'\n'}</Text>
          Contact @satislomxon on Telegram. We sell the Foundation Digital SAT series.{'\n\n'}
          <Text style={[styles.infoBold, { color: C.text }]}>Q: I forgot my password. What do I do?{'\n'}</Text>
          Tap “Forgot password?” on the sign-in screen, or open{' '}
          <Text style={[styles.infoBold, { color: C.accent }]} onPress={openForgotPassword} accessibilityRole="link">
            satecosystem.uz/forgot-password
          </Text>
          , and we will email you a reset link. If you still know your current password, change it in Profile → Change Password.{'\n\n'}
          <Text style={[styles.infoBold, { color: C.text }]}>Q: Why is my video not loading?{'\n'}</Text>
          YouTube lessons open in YouTube; other lessons play in the app or open in the browser.
        </Text>
      </InfoModal>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingHorizontal: 20, paddingBottom: 48 },

  pageTitle: {
    fontSize: 16, fontWeight: '900',
    textAlign: 'center', letterSpacing: 1.2, marginBottom: 24,
  },

  userCard: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    borderRadius: 20, padding: 18, marginBottom: 14,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.06, shadowRadius: 10, elevation: 3,
  },
  avatar: {
    width: 56, height: 56, borderRadius: 28,
    backgroundColor: '#2563EB', alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { color: '#fff', fontSize: 22, fontWeight: '800' },
  userInfo: { flex: 1 },
  userName: { fontSize: 17, fontWeight: '800' },
  userEmail: { fontSize: 13, marginTop: 2 },
  planBadge: { borderWidth: 1.5, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4 },
  planBadgeText: { fontSize: 11, fontWeight: '800' },

  planCard: {
    flexDirection: 'row', alignItems: 'center',
    borderRadius: 16, padding: 16, marginBottom: 12, borderWidth: 1.5,
  },
  planCardLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  planCardTitle: { fontSize: 14, fontWeight: '800', marginBottom: 2 },
  planCardSub: { fontSize: 12 },


  sectionLabel: { fontSize: 13, fontWeight: '600', marginBottom: 10, letterSpacing: 0.5 },

  card: {
    borderRadius: 20, overflow: 'hidden', marginBottom: 20,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.05, shadowRadius: 10, elevation: 3,
  },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    paddingHorizontal: 16, paddingVertical: 14,
  },
  rowIconWrap: {
    width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
  },
  rowBody: { flex: 1 },
  rowTitle: { fontSize: 15, fontWeight: '700' },
  rowSub: { fontSize: 12, marginTop: 2 },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 70 },

  /* Modals */
  modalOverlay: { flex: 1, justifyContent: 'flex-end' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  modalSheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingBottom: 32 },
  modalHandle: {
    width: 36, height: 4, borderRadius: 2,
    alignSelf: 'center', marginTop: 12, marginBottom: 8,
  },
  modalHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingVertical: 12, borderBottomWidth: 1,
  },
  modalTitle: { fontSize: 17, fontWeight: '800' },
  modalClose: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },

  fieldGroup: { paddingHorizontal: 20, marginTop: 18 },
  fieldLabel: { fontSize: 13, fontWeight: '700', marginBottom: 8 },
  fieldInput: {
    borderRadius: 14, paddingHorizontal: 16, paddingVertical: 14,
    fontSize: 15, borderWidth: 1.5,
  },
  pwRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  eyeBtn: {
    width: 44, height: 50, alignItems: 'center', justifyContent: 'center',
    borderRadius: 14, borderWidth: 1.5,
  },

  saveBtn: {
    marginHorizontal: 20, marginTop: 24, height: 52, borderRadius: 16,
    backgroundColor: '#2563EB', alignItems: 'center', justifyContent: 'center',
  },
  saveBtnDisabled: { opacity: 0.4 },
  dangerBtn: {
    marginHorizontal: 20, marginTop: 24, height: 52, borderRadius: 16,
    backgroundColor: '#EF4444', alignItems: 'center', justifyContent: 'center',
  },

  warnBox: { marginHorizontal: 20, marginTop: 18, borderRadius: 14, borderWidth: 1.5, padding: 14, gap: 8 },
  warnHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  warnTitle: { fontSize: 14, fontWeight: '800', color: '#EF4444' },
  warnItem: { fontSize: 13, lineHeight: 19 },
  saveBtnText: { color: '#fff', fontSize: 16, fontWeight: '800' },

  infoText: { fontSize: 14, lineHeight: 22 },
  infoBold: { fontWeight: '700' },
});

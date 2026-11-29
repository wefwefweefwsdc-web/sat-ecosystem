import { useState } from 'react';
import { View, Text, Pressable, StyleSheet, Linking, LayoutAnimation } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { Sparkles, ChevronDown, ChevronUp, FileText } from 'lucide-react-native';
import { AI_PROVIDER, PRIVACY_URL } from '../lib/aiConsent';

/** Exactly what each AI feature sends — the two requests carry different things (App Store 5.1.2(i)). */
const BULLETS = {
  assistant: ['What you type in this chat', 'Your earlier messages in this chat', 'The name of the screen you are on'],
  tutor: [
    'This question, its topic, answer choices and any passage',
    'The correct answer and the explanation',
    'Your answer, and whether it was right',
    'What you type in this chat',
  ],
} as const;

async function openPrivacyPolicy() {
  try {
    await WebBrowser.openBrowserAsync(PRIVACY_URL);
  } catch {
    Linking.openURL(PRIVACY_URL).catch(() => {});
  }
}

/**
 * The one-time "this is an AI" step before Domla sends anything. Short on purpose: one line that
 * says who answers, the policy one tap away, the full list of what is sent behind "What is sent",
 * and one Accept button. Nothing is sent until Accept (App Store 5.1.2(i)).
 */
export function AiConsentCard({ variant, onAllow, onDecline }: {
  variant: 'assistant' | 'tutor';
  onAllow: () => void;
  onDecline: () => void;
}) {
  const [open, setOpen] = useState(false);
  const toggle = () => {
    LayoutAnimation.configureNext(LayoutAnimation.create(200, 'easeInEaseOut', 'opacity'));
    setOpen(o => !o);
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.card}>
        <View style={styles.head}>
          <View style={styles.iconTile}><Sparkles size={18} color="#c4b5fd" /></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>Domla is an AI helper</Text>
            <Text style={styles.body}>
              Answers come from an outside AI service ({AI_PROVIDER}). Your name, email and phone are never sent.
            </Text>
          </View>
        </View>

        {open ? (
          <View style={styles.details}>
            <Text style={styles.detailsHead}>To answer you, it receives:</Text>
            {BULLETS[variant].map(b => (
              <View key={b} style={styles.bulletRow}>
                <View style={styles.dot} />
                <Text style={[styles.detailText, { flex: 1 }]}>{b}</Text>
              </View>
            ))}
          </View>
        ) : null}

        <View style={styles.links}>
          <Pressable onPress={openPrivacyPolicy} hitSlop={8} accessibilityRole="link" style={styles.linkBtn}>
            <FileText size={13} color="#c4b5fd" />
            <Text style={styles.link}>Read policy</Text>
          </Pressable>
          <Pressable onPress={toggle} hitSlop={8} style={styles.linkBtn}>
            <Text style={styles.linkMuted}>What is sent</Text>
            {open ? <ChevronUp size={13} color="#94a3b8" /> : <ChevronDown size={13} color="#94a3b8" />}
          </Pressable>
        </View>

        <Pressable
          onPress={onAllow}
          style={({ pressed }) => [styles.accept, pressed && { opacity: 0.85, transform: [{ scale: 0.98 }] }]}
        >
          <Text style={styles.acceptText}>Accept & continue</Text>
        </Pressable>
        <Pressable onPress={onDecline} hitSlop={6} style={styles.later}>
          <Text style={styles.laterText}>Not now</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  card: {
    backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: 18, padding: 16, gap: 12,
    borderWidth: 1, borderColor: 'rgba(139,92,246,0.25)',
  },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  iconTile: {
    width: 38, height: 38, borderRadius: 12, backgroundColor: 'rgba(139,92,246,0.18)',
    alignItems: 'center', justifyContent: 'center',
  },
  title: { color: '#fff', fontSize: 15, fontWeight: '800' },
  body: { color: 'rgba(255,255,255,0.7)', fontSize: 13, lineHeight: 19, marginTop: 3 },
  details: { backgroundColor: 'rgba(0,0,0,0.2)', borderRadius: 12, padding: 12, gap: 6 },
  detailsHead: { color: 'rgba(255,255,255,0.6)', fontSize: 12, fontWeight: '700' },
  detailText: { color: 'rgba(255,255,255,0.75)', fontSize: 12.5, lineHeight: 18 },
  bulletRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#a78bfa', marginTop: 7 },
  links: { flexDirection: 'row', alignItems: 'center', gap: 18 },
  linkBtn: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  link: { color: '#c4b5fd', fontSize: 13, fontWeight: '700' },
  linkMuted: { color: '#94a3b8', fontSize: 13, fontWeight: '600' },
  accept: {
    height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#7c3aed',
  },
  acceptText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  later: { alignSelf: 'center', paddingVertical: 2 },
  laterText: { color: 'rgba(255,255,255,0.5)', fontSize: 13, fontWeight: '600' },
});

import { DomlaBadge } from './DomlaBadge';
import { ReportProblem } from './ReportProblem';
import { useState, useRef, useEffect } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, ScrollView,
  StyleSheet, Modal, KeyboardAvoidingView, Platform, Animated,
  Dimensions, Linking,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Sparkles, X, Send, ChevronRight, ArrowRight } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import api from '../lib/axios';
import { PLANS_VISIBLE } from '../lib/plan';
import { useAiConsent } from '../lib/aiConsent';
import { AiConsentCard } from './AiConsentCard';

// Map AI-generated paths → correct Expo Router paths.
// Covers canonical paths AND common AI hallucinations/variants.
const ROUTE_MAP: Record<string, string> = {
  // Canonical (what the backend prompt says to use)
  '/home': '/(student)/home',
  '/courses': '/(student)/courses',
  '/vocab': '/(student)/vocab',
  '/math-vocab': '/(student)/math-vocab',
  '/profile': '/(student)/profile',

  // Vocabulary variants the LLM commonly generates
  '/vocabulary': '/(student)/vocab',
  '/english-vocab': '/(student)/vocab',
  '/english-vocabulary': '/(student)/vocab',
  '/words': '/(student)/vocab',
  '/flashcards': '/(student)/vocab',
  '/vocab/index': '/(student)/vocab',

  // Math vocab variants
  '/math-vocabulary': '/(student)/math-vocab',
  '/math-words': '/(student)/math-vocab',
  '/math-flashcards': '/(student)/math-vocab',

  // Home/dashboard variants
  '/today': '/(student)/home',
  '/dashboard': '/(student)/courses',
  '/student': '/(student)/courses',
  '/courses/index': '/(student)/courses',

  // Profile/settings variants
  '/settings': '/(student)/profile',
  '/account': '/(student)/profile',

  // Plans: the in-app Standard subscription (store billing). Drills, tests and insights left
  // the app, so a link to them maps to nothing and is dropped.
  ...(PLANS_VISIBLE ? { '/plans': '/(student)/plans', '/subscription': '/(student)/plans' } : {}),
};

const { height: SCREEN_H } = Dimensions.get('window');

interface AssistantAction { label: string; url: string }
interface MsgItem { role: 'user' | 'assistant'; content: string; actions?: AssistantAction[] }

interface Props { pagePath: string }

// What shortcuts to show per screen before any chat
const SHORTCUTS: Record<string, Array<{ label: string; url: string; external?: boolean }>> = {
  'courses': [
    { label: '📖 My courses', url: '/(student)/courses' },
    { label: '📝 Vocabulary', url: '/(student)/vocab' },
    { label: '🧮 Math Vocab', url: '/(student)/math-vocab' },
    { label: '📩 Order SAT book', url: 'https://t.me/satislomxon', external: true },
  ],
  'vocab': [
    { label: '📖 Back to courses', url: '/(student)/courses' },
    { label: '🧮 Math Vocab', url: '/(student)/math-vocab' },
    { label: '📩 Order book', url: 'https://t.me/satislomxon', external: true },
  ],
  'math-vocab': [
    { label: '📖 Courses', url: '/(student)/courses' },
    { label: '📝 English Vocab', url: '/(student)/vocab' },
    { label: '📩 Order book', url: 'https://t.me/satislomxon', external: true },
  ],
  'profile': [
    { label: '📖 Go to courses', url: '/(student)/courses' },
    { label: '📩 Contact admin', url: 'https://t.me/satislomxon', external: true },
  ],
};

function getShortcuts(path: string) {
  const key = Object.keys(SHORTCUTS).find((k) => path.includes(k)) ?? 'courses';
  // The Telegram links lead to sales, so iOS drops them (App Store 3.1.1).
  return SHORTCUTS[key].filter(s => !s.external);
}

/** A chip the app can actually open: a known route, or (off iOS) a web link. */
function isUsableAction(a: AssistantAction): boolean {
  if (/^https?:/i.test(a.url)) return false;
  return Boolean(ROUTE_MAP[a.url] ?? ROUTE_MAP[a.url.split('?')[0]]);
}

async function callAssistant(
  message: string,
  history: Array<{ role: string; content: string }>,
  pagePath: string,
): Promise<{ reply: string; actions: AssistantAction[] }> {
  const res = await api.post('/ai/assistant', {
    message,
    history,
    page_path: `mobile/${pagePath}`,
  });
  return res.data;
}

function TypingDots() {
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(anim, { toValue: 1, duration: 400, useNativeDriver: true }),
        Animated.timing(anim, { toValue: 0, duration: 400, useNativeDriver: true }),
      ]),
    ).start();
  }, []);
  return (
    <View style={styles.dotsRow}>
      {[0, 1, 2].map((i) => (
        <Animated.View
          key={i}
          style={[styles.dot, { opacity: anim, transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [0, -4] }) }] }]}
        />
      ))}
    </View>
  );
}

export function AiAssistant({ pagePath }: Props) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<MsgItem[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const consent = useAiConsent();

  // Reset on page change
  useEffect(() => { setMessages([]); setInput(''); }, [pagePath]);

  const send = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || loading || !consent.granted) return;
    setMessages((prev) => [...prev, { role: 'user', content: trimmed }]);
    setInput('');
    setLoading(true);
    const history = messages.slice(-20).map((m) => ({ role: m.role, content: m.content }));
    try {
      const result = await callAssistant(trimmed, history, pagePath);
      setMessages((prev) => [...prev, { role: 'assistant', content: result.reply, actions: (result.actions ?? []).filter(isUsableAction) }]);
    } catch {
      setMessages((prev) => [...prev, { role: 'assistant', content: 'AI Assistant is not available right now.', actions: [] }]);
    } finally {
      setLoading(false);
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);
    }
  };

  const handleAction = (action: AssistantAction) => {
    if (/^https?:/i.test(action.url)) {
      if (PLANS_VISIBLE) Linking.openURL(action.url).catch(() => {});
    } else {
      const mapped = ROUTE_MAP[action.url] ?? ROUTE_MAP[action.url.split('?')[0]];
      if (mapped) {
        try {
          router.push(mapped as any);
          setOpen(false);
        } catch {
          // silently ignore unmatched routes
        }
      }
    }
  };

  const handleShortcut = (s: { label: string; url: string; external?: boolean }) => {
    if (s.external) {
      if (PLANS_VISIBLE) Linking.openURL(s.url).catch(() => {});
    } else {
      try {
        router.push(s.url as any);
        setOpen(false);
      } catch {
        // silently ignore unmatched routes
      }
    }
  };

  const shortcuts = getShortcuts(pagePath);
  const isEmpty = messages.length === 0 && !loading;

  return (
    <>
      {/* Floating button */}
      {!open && (
        <TouchableOpacity
          style={[styles.fab, { bottom: insets.bottom + 80 }]}
          accessibilityRole="button"
          accessibilityLabel="Open Domla assistant"
          onPress={() => setOpen(true)}
          activeOpacity={0.85}
        >
          <DomlaBadge />
        </TouchableOpacity>
      )}

      {/* Chat panel as Modal */}
      <Modal
        visible={open}
        transparent
        animationType="slide"
        onRequestClose={() => setOpen(false)}
      >
        <KeyboardAvoidingView
          style={styles.overlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={() => setOpen(false)} />
          <View style={[styles.panel, { paddingBottom: insets.bottom + 12, maxHeight: SCREEN_H * 0.72 }]}>
            {/* Handle */}
            <View style={styles.handle} />

            {/* Header */}
            <View style={styles.header}>
              <View style={styles.headerIcon}>
                <Sparkles size={16} color="#a78bfa" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.headerTitle}>Domla</Text>
                <Text style={styles.headerSub}>Study help &amp; support</Text>
              </View>
              <TouchableOpacity onPress={() => setOpen(false)} style={styles.closeBtn}>
                <X size={18} color="#94A3B8" />
              </TouchableOpacity>
            </View>

            <ReportProblem onPrepare={() => setOpen(false)} />

            {/* Asked once per account, before anything is sent (App Store 5.1.2(i)) */}
            {consent.ready && !consent.granted && (
              <AiConsentCard variant="assistant" onAllow={consent.grant} onDecline={() => setOpen(false)} />
            )}

            {/* Quick shortcuts (empty state) */}
            {consent.granted && isEmpty && (
              <View style={styles.shortcuts}>
                <Text style={styles.shortcutsLabel}>QUICK LINKS</Text>
                {shortcuts.map((s) => (
                  <TouchableOpacity
                    key={s.url}
                    style={styles.shortcutRow}
                    onPress={() => handleShortcut(s)}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.shortcutLabel}>{s.label}</Text>
                    <ArrowRight size={14} color="#64748B" />
                  </TouchableOpacity>
                ))}
                <Text style={styles.orAsk}>or ask a question below</Text>
              </View>
            )}

            {/* Messages */}
            {consent.granted && !isEmpty && (
              <ScrollView
                ref={scrollRef}
                style={styles.messages}
                contentContainerStyle={styles.messagesContent}
                showsVerticalScrollIndicator={false}
              >
                {messages.map((msg, i) => (
                  <View key={i} style={styles.msgGroup}>
                    <View style={[
                      styles.bubble,
                      msg.role === 'user' ? styles.bubbleUser : styles.bubbleAi,
                    ]}>
                      <Text style={msg.role === 'user' ? styles.bubbleTextUser : styles.bubbleTextAi}>
                        {msg.content}
                      </Text>
                    </View>
                    {msg.role === 'assistant' && msg.actions && msg.actions.length > 0 && (
                      <View style={styles.actions}>
                        {msg.actions.map((a, j) => (
                          <TouchableOpacity
                            key={j}
                            style={styles.actionBtn}
                            onPress={() => handleAction(a)}
                            activeOpacity={0.8}
                          >
                            <Text style={styles.actionBtnText}>{a.label}</Text>
                            <ChevronRight size={12} color="#7c3aed" />
                          </TouchableOpacity>
                        ))}
                      </View>
                    )}
                  </View>
                ))}
                {loading && (
                  <View style={[styles.bubble, styles.bubbleAi]}>
                    <TypingDots />
                  </View>
                )}
              </ScrollView>
            )}

            {/* Input */}
            {consent.granted && (
              <View style={styles.inputRow}>
                <TextInput
                  style={styles.input}
                  maxLength={4000}
                  value={input}
                  onChangeText={setInput}
                  placeholder="Ask anything…"
                  placeholderTextColor="#94A3B8"
                  onSubmitEditing={() => send(input)}
                  returnKeyType="send"
                  editable={!loading}
                  multiline={false}
                />
                <TouchableOpacity
                  style={[styles.sendBtn, (!input.trim() || loading) && styles.sendBtnDisabled]}
                  onPress={() => send(input)}
                  disabled={!input.trim() || loading}
                  activeOpacity={0.8}
                >
                  <Send size={16} color="#fff" />
                </TouchableOpacity>
              </View>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: 'absolute', right: 20,
    width: 105, height: 48, borderRadius: 16,
    backgroundColor: '#1e1b4b',
    alignItems: 'center', justifyContent: 'center',
    shadowColor: '#6366f1', shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.45, shadowRadius: 14, elevation: 10,
    zIndex: 100,
  },

  overlay: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { flex: 1 },

  panel: {
    backgroundColor: '#0f172a',
    borderTopLeftRadius: 28, borderTopRightRadius: 28,
    paddingTop: 12,
  },

  handle: {
    width: 36, height: 4, backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 2, alignSelf: 'center', marginBottom: 16,
  },

  header: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 20, paddingBottom: 16,
    borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.08)',
  },
  headerIcon: {
    width: 32, height: 32, borderRadius: 10,
    backgroundColor: 'rgba(139,92,246,0.2)',
    alignItems: 'center', justifyContent: 'center',
  },
  headerTitle: { color: '#fff', fontSize: 14, fontWeight: '700' },
  headerSub: { color: 'rgba(255,255,255,0.4)', fontSize: 11, marginTop: 1 },
  closeBtn: {
    width: 30, height: 30, borderRadius: 8,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.06)',
  },

  shortcuts: { paddingHorizontal: 16, paddingTop: 16, gap: 8 },
  shortcutsLabel: {
    fontSize: 10, fontWeight: '700', color: 'rgba(255,255,255,0.3)',
    letterSpacing: 1.5, marginBottom: 4,
  },
  shortcutRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 14, paddingVertical: 12,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)',
  },
  shortcutLabel: { color: 'rgba(255,255,255,0.75)', fontSize: 13, fontWeight: '500' },
  orAsk: {
    fontSize: 11, color: 'rgba(255,255,255,0.25)',
    textAlign: 'center', marginTop: 8, marginBottom: 4,
  },

  messages: { maxHeight: 280 },
  messagesContent: { padding: 16, gap: 10 },

  msgGroup: { gap: 8 },
  bubble: {
    maxWidth: '80%', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10,
  },
  bubbleUser: {
    alignSelf: 'flex-end',
    backgroundColor: 'rgba(139,92,246,0.45)',
    borderBottomRightRadius: 4,
  },
  bubbleAi: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderBottomLeftRadius: 4,
  },
  bubbleTextUser: { color: '#fff', fontSize: 13, lineHeight: 20 },
  bubbleTextAi: { color: 'rgba(255,255,255,0.85)', fontSize: 13, lineHeight: 20 },

  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginLeft: 4 },
  actionBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 12, paddingVertical: 6,
    backgroundColor: 'rgba(139,92,246,0.15)',
    borderRadius: 20, borderWidth: 1, borderColor: 'rgba(139,92,246,0.35)',
  },
  actionBtnText: { color: '#c4b5fd', fontSize: 12, fontWeight: '600' },

  dotsRow: { flexDirection: 'row', gap: 6, paddingHorizontal: 4, paddingVertical: 4 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#94A3B8' },

  inputRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    marginHorizontal: 16, marginTop: 12,
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderRadius: 16, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)',
    paddingHorizontal: 14, paddingVertical: 10,
  },
  input: {
    flex: 1, color: '#fff', fontSize: 14,
    padding: 0, margin: 0,
  },
  sendBtn: {
    width: 32, height: 32, borderRadius: 10,
    backgroundColor: 'rgba(139,92,246,0.7)',
    alignItems: 'center', justifyContent: 'center',
  },
  sendBtnDisabled: { opacity: 0.35 },
});

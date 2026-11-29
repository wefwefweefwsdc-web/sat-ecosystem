import { ReactNode, useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, Animated, Alert, KeyboardAvoidingView, Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X, ChevronLeft, ChevronRight } from 'lucide-react-native';
import { useThemeStore } from '../../store/theme';
import { LIGHT, DARK } from '../../lib/colors';
import { QuestionView, type QuestionLike } from './QuestionView';

interface Props {
  title: string;
  questions: QuestionLike[];
  answers: Record<number, string | null>;
  onAnswer: (questionId: number, value: string | null) => void;
  onSubmit: () => void;
  submitting: boolean;
  onClose: () => void;
  /** Beside the title: the unit test's clock. */
  headerRight?: ReactNode;
  /** What the confirmation says the button does, e.g. "Hand in". */
  submitLabel?: string;
}

/**
 * The paper a pupil works through, one question at a time: a numbered strip to jump about, the
 * question, then Back / Next, and on the last one the hand-in button, which asks first when
 * questions are still blank. Homework and unit tests both run in it.
 */
export function QuestionRunner({
  title, questions, answers, onAnswer, onSubmit, submitting, onClose, headerRight, submitLabel = 'Submit',
}: Props) {
  const insets = useSafeAreaInsets();
  const dark = useThemeStore(s => s.isDark);
  const C = dark ? DARK : LIGHT;
  const [index, setIndex] = useState(0);
  const scrollRef = useRef<ScrollView>(null);
  const stripRef = useRef<ScrollView>(null);

  const fade = useRef(new Animated.Value(1)).current;
  const slide = useRef(new Animated.Value(0)).current;
  const progress = useRef(new Animated.Value(0)).current;

  const total = questions.length;
  const answered = questions.filter(q => answers[q.id] != null && answers[q.id] !== '').length;

  useEffect(() => {
    Animated.timing(progress, { toValue: answered / Math.max(1, total), duration: 260, useNativeDriver: false }).start();
  }, [answered, total, progress]);

  const go = (next: number) => {
    if (next < 0 || next >= total || next === index) return;
    const dir = next > index ? 1 : -1;
    slide.setValue(18 * dir);
    fade.setValue(0);
    setIndex(next);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    stripRef.current?.scrollTo({ x: Math.max(0, next * 44 - 120), animated: true });
    Animated.parallel([
      Animated.timing(fade, { toValue: 1, duration: 200, useNativeDriver: true }),
      Animated.spring(slide, { toValue: 0, useNativeDriver: true, speed: 22, bounciness: 4 }),
    ]).start();
  };

  const submit = () => {
    const blank = total - answered;
    Alert.alert(
      blank > 0 ? `${blank} question${blank === 1 ? '' : 's'} still blank` : `${submitLabel}?`,
      blank > 0 ? 'Blank questions count as wrong. Hand it in anyway?' : 'You cannot change your answers after this.',
      [
        { text: 'Keep working', style: 'cancel' },
        { text: submitLabel, style: blank > 0 ? 'destructive' : 'default', onPress: onSubmit },
      ],
    );
  };

  const q = questions[index];
  if (!q) return null;
  const last = index === total - 1;

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: C.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={[styles.header, { paddingTop: insets.top + 8, backgroundColor: C.surface, borderBottomColor: C.border }]}>
        <View style={styles.headerRow}>
          <Pressable onPress={onClose} hitSlop={10} style={[styles.iconBtn, { backgroundColor: C.surfaceAlt }]} accessibilityLabel="Close">
            <X size={18} color={C.text} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, { color: C.text }]} numberOfLines={1}>{title}</Text>
            <Text style={[styles.sub, { color: C.textSub }]}>
              Question {index + 1} of {total} · {answered} answered
            </Text>
          </View>
          {headerRight}
        </View>
        <View style={[styles.track, { backgroundColor: C.surfaceAlt }]}>
          <Animated.View
            style={[
              styles.fill,
              { backgroundColor: C.accent, width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) },
            ]}
          />
        </View>
        <ScrollView
          ref={stripRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.strip}
        >
          {questions.map((item, i) => {
            const done = answers[item.id] != null && answers[item.id] !== '';
            const current = i === index;
            return (
              <Pressable
                key={item.id}
                onPress={() => go(i)}
                style={[
                  styles.chip,
                  { borderColor: current ? C.accent : done ? C.accentSoft : C.border, backgroundColor: done ? C.accentSoft : C.surface },
                  current && { borderWidth: 2 },
                ]}
                accessibilityLabel={`Question ${i + 1}${done ? ', answered' : ''}`}
              >
                <Text style={[styles.chipText, { color: current || done ? C.accent : C.textSub }]}>{i + 1}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      <ScrollView ref={scrollRef} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Animated.View style={{ opacity: fade, transform: [{ translateX: slide }] }}>
          <QuestionView
            key={q.id}
            q={q}
            C={C}
            dark={dark}
            answer={answers[q.id] ?? null}
            onAnswer={v => onAnswer(q.id, v)}
          />
        </Animated.View>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + 12, backgroundColor: C.surface, borderTopColor: C.border }]}>
        <Pressable
          onPress={() => go(index - 1)}
          disabled={index === 0}
          style={({ pressed }) => [
            styles.navBtn, { borderColor: C.border, opacity: index === 0 ? 0.4 : pressed ? 0.7 : 1 },
          ]}
        >
          <ChevronLeft size={18} color={C.text} />
          <Text style={[styles.navText, { color: C.text }]}>Back</Text>
        </Pressable>
        {last ? (
          <Pressable
            onPress={submit}
            disabled={submitting}
            style={({ pressed }) => [styles.primary, { backgroundColor: '#10B981', opacity: submitting ? 0.6 : pressed ? 0.85 : 1 }]}
          >
            <Text style={styles.primaryText}>{submitting ? 'Handing in…' : submitLabel}</Text>
          </Pressable>
        ) : (
          <Pressable
            onPress={() => go(index + 1)}
            style={({ pressed }) => [styles.primary, { backgroundColor: C.accent, opacity: pressed ? 0.85 : 1 }]}
          >
            <Text style={styles.primaryText}>Next</Text>
            <ChevronRight size={18} color="#fff" />
          </Pressable>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

/** mm:ss to a fixed deadline; red in the last five minutes; calls onExpire once at zero. */
export function Countdown({ deadline, onExpire }: { deadline: number; onExpire: () => void }) {
  const dark = useThemeStore(s => s.isDark);
  const C = dark ? DARK : LIGHT;
  const [now, setNow] = useState(Date.now());
  const fired = useRef(false);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, Math.round((deadline - now) / 1000));
  useEffect(() => {
    if (left === 0 && !fired.current) {
      fired.current = true;
      onExpire();
    }
  }, [left, onExpire]);
  const low = left <= 300;
  const mm = Math.floor(left / 60);
  const ss = String(left % 60).padStart(2, '0');
  return (
    <View style={[styles.clock, { backgroundColor: low ? '#FEE2E2' : C.surfaceAlt }]}>
      <Text style={[styles.clockText, { color: low ? '#B91C1C' : C.text }]}>{mm}:{ss}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconBtn: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 16, fontWeight: '800' },
  sub: { fontSize: 12, fontWeight: '600', marginTop: 1 },
  track: { height: 4, borderRadius: 2, marginTop: 12, overflow: 'hidden' },
  fill: { height: 4, borderRadius: 2 },
  strip: { gap: 8, paddingVertical: 10 },
  chip: { width: 36, height: 36, borderRadius: 11, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  chipText: { fontSize: 13, fontWeight: '800' },
  body: { padding: 18, paddingBottom: 32 },
  footer: {
    flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  navBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderRadius: 14,
    paddingHorizontal: 16, paddingVertical: 14,
  },
  navText: { fontSize: 15, fontWeight: '700' },
  primary: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderRadius: 14, paddingVertical: 14,
  },
  primaryText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  clock: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10 },
  clockText: { fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] },
});

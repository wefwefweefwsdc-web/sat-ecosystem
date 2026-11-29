import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, Alert, ScrollView } from 'react-native';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter, useFocusEffect, Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, Check, RotateCcw, ListChecks } from 'lucide-react-native';
import { mathVocabService } from '../../../../services/mathVocab';
import { useColors } from '../../../../lib/useColors';
import { useThemeStore } from '../../../../store/theme';
import { ScreenState } from '../../../../components/exam/ScreenState';
import { ScoreRing } from '../../../../components/exam/ScoreRing';
import { FadeIn } from '../../../../components/vocab/FadeIn';
import { MATH } from '../../../../components/vocab/MathUnitRow';
import type { MathVocabSubmitResult } from '../../../../types/mathVocab';

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
const GOOD = '#10B981';

export default function MathVocabQuizScreen() {
  const { unitId } = useLocalSearchParams<{ unitId: string }>();
  const C = useColors();
  // This is a tab screen, so it stays mounted after the student leaves. Dropping the session on
  // blur makes every visit (same unit or another) a new attempt, rather than reopening the last
  // result, whose Review button would point at the wrong unit.
  const [focused, setFocused] = useState(true);
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));

  if (!focused) return <ScreenState C={C} loading />;
  return <QuizSession key={unitId} unitId={unitId} />;
}

function QuizSession({ unitId }: { unitId: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const C = useColors();
  const dark = useThemeStore(s => s.isDark);
  const insets = useSafeAreaInsets();
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [current, setCurrent] = useState(0);
  const [result, setResult] = useState<MathVocabSubmitResult | null>(null);
  const [restarting, setRestarting] = useState(false);
  const advance = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (advance.current) clearTimeout(advance.current); }, []);

  const { data: quiz, isPending, isError, error, refetch } = useQuery({
    queryKey: ['math-vocab-quiz', unitId],
    queryFn: () => mathVocabService.startQuiz(Number(unitId)),
    // Starting a quiz creates an attempt, so it is never re-sent behind the student's back (no
    // automatic retry, no background refetch) and never served from cache to a later visit.
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });

  const submitMutation = useMutation({
    mutationFn: () => mathVocabService.submitQuiz(Number(unitId), quiz!.attempt_id, answers),
    onSuccess: (data) => {
      setResult(data);
      // The unit lists show the best score and the unlock chain, and this result can change both.
      queryClient.invalidateQueries({ queryKey: ['math-vocab-units'] });
    },
    onError: () => Alert.alert('Not sent', 'The quiz did not reach the server. Check your connection and try again.'),
  });

  // A new attempt, on the student's own tap only.
  const again = async () => {
    setRestarting(true);
    await refetch();
    setAnswers({});
    setCurrent(0);
    setResult(null);
    setRestarting(false);
  };

  if (isError) {
    const detail = (error as any)?.response?.data?.detail;
    return (
      <ScreenState
        C={C}
        message={typeof detail === 'string' ? detail : 'The quiz did not start. Check your connection and try again.'}
        onRetry={() => refetch()}
        onBack={() => router.back()}
      />
    );
  }
  if (isPending || restarting) return <ScreenState C={C} loading />;

  if (result) {
    const pct = Math.round(result.percentage);
    const tone = result.passed ? GOOD : pct >= 40 ? '#F59E0B' : '#EF4444';
    return (
      <>
        <Stack.Screen options={{ headerShown: false }} />
        <ScrollView
          style={{ flex: 1, backgroundColor: C.bg }}
          contentContainerStyle={[styles.result, { paddingTop: insets.top + 40, paddingBottom: insets.bottom + 24 }]}
        >
          <FadeIn style={[styles.resultCard, { backgroundColor: C.surface, borderColor: C.border }]}>
            <Text style={[styles.kicker, { color: MATH }]}>Math terms quiz</Text>
            <ScoreRing pct={pct} color={tone} C={C} size={160} caption={`${result.score_correct} of ${result.score_total} right`} />
            <Text style={[styles.verdict, { color: tone }]}>
              {result.passed ? 'Passed. The next unit is open.' : '70% passes. Look at the cards, then try again.'}
            </Text>
            <View style={styles.resultBtns}>
              {/* The API reviews a passing attempt only (403 below 70%), which is exactly `passed`. */}
              {result.passed ? (
                <Pressable
                  onPress={() => router.push(`/(student)/math-vocab/${unitId}/review?attemptId=${result.attempt_id}` as any)}
                  style={({ pressed }) => [styles.primary, { backgroundColor: MATH }, pressed && styles.pressed]}
                >
                  <ListChecks size={16} color="#fff" />
                  <Text style={styles.primaryText}>See answers</Text>
                </Pressable>
              ) : (
                <Pressable onPress={again} style={({ pressed }) => [styles.primary, { backgroundColor: MATH }, pressed && styles.pressed]}>
                  <RotateCcw size={16} color="#fff" />
                  <Text style={styles.primaryText}>Try again</Text>
                </Pressable>
              )}
              <Pressable onPress={() => router.back()} style={({ pressed }) => [styles.ghost, { borderColor: C.border }, pressed && styles.pressed]}>
                <Text style={[styles.ghostText, { color: C.text }]}>Back to units</Text>
              </Pressable>
            </View>
          </FadeIn>
        </ScrollView>
      </>
    );
  }

  const qs = quiz.questions;
  const n = qs.length;
  const q = qs[current];
  if (!q) return <ScreenState C={C} message="This quiz has no questions yet." onBack={() => router.back()} />;
  const answered = qs.filter(x => answers[x.word_id] != null).length;
  const last = current === n - 1;

  const pick = (opt: string) => {
    const first = answers[q.word_id] == null;
    setAnswers(prev => ({ ...prev, [q.word_id]: opt }));
    // A first answer moves on by itself; changing one later leaves you where you are.
    if (first && !last) {
      if (advance.current) clearTimeout(advance.current);
      advance.current = setTimeout(() => setCurrent(c => Math.min(c + 1, n - 1)), 280);
    }
  };

  const submit = () => {
    const blank = n - answered;
    if (blank > 0) {
      Alert.alert(
        `${blank} not answered`,
        'A blank one counts as wrong. Hand it in anyway?',
        [{ text: 'Keep going', style: 'cancel' }, { text: 'Hand in', style: 'destructive', onPress: () => submitMutation.mutate() }],
      );
    } else submitMutation.mutate();
  };

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ flex: 1, backgroundColor: C.bg }}>
        <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
          <View style={styles.headRow}>
            <Pressable onPress={() => router.back()} hitSlop={10} style={[styles.back, { backgroundColor: C.surfaceAlt }]}>
              <ChevronLeft size={20} color={C.text} />
            </Pressable>
            <View style={{ flex: 1 }}>
              <Text style={[styles.kicker, { color: MATH }]}>Math terms quiz</Text>
              <Text style={[styles.title, { color: C.text }]}>Question {current + 1} of {n}</Text>
            </View>
            <Text style={[styles.answered, { color: C.textSub }]}>{answered}/{n} done</Text>
          </View>
          {/* One dot per question: filled once answered, ringed where you are. Tap one to jump. */}
          <View style={styles.dots}>
            {qs.map((x, k) => {
              const done = answers[x.word_id] != null;
              const here = k === current;
              return (
                <Pressable
                  key={x.word_id}
                  onPress={() => setCurrent(k)}
                  hitSlop={4}
                  style={[styles.dot, {
                    backgroundColor: done ? MATH : C.surfaceAlt,
                    borderColor: here ? (dark ? '#fff' : C.text) : 'transparent',
                  }]}
                />
              );
            })}
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <FadeIn key={q.word_id} style={{ gap: 12 }}>
            <View style={[styles.wordCard, { backgroundColor: C.surface, borderColor: C.border }, !dark && styles.shadow]}>
              <Text style={[styles.ask, { color: C.textMuted }]}>What does this mean?</Text>
              <Text style={[styles.word, { color: C.text }]}>{q.word}</Text>
            </View>
            {q.options.map((opt, k) => {
              const on = answers[q.word_id] === opt;
              return (
                <Pressable
                  key={`${k}-${opt}`}
                  onPress={() => pick(opt)}
                  style={({ pressed }) => [
                    styles.opt,
                    {
                      backgroundColor: on ? MATH + (dark ? '33' : '14') : C.surface,
                      borderColor: on ? MATH : C.border,
                    },
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={[styles.letter, { backgroundColor: on ? MATH : C.surfaceAlt }]}>
                    {on ? <Check size={14} color="#fff" strokeWidth={3} />
                      : <Text style={[styles.letterText, { color: C.textSub }]}>{LETTERS[k] ?? k + 1}</Text>}
                  </View>
                  <Text style={[styles.optText, { color: C.text }, on && { fontWeight: '700' }]}>{opt}</Text>
                </Pressable>
              );
            })}
          </FadeIn>
        </ScrollView>

        <View style={[styles.nav, { paddingBottom: insets.bottom + 12, borderTopColor: C.border, backgroundColor: C.surface }]}>
          <Pressable
            onPress={() => setCurrent(c => c - 1)}
            disabled={current === 0}
            style={({ pressed }) => [styles.navBack, { borderColor: C.border, opacity: current === 0 ? 0.4 : 1 }, pressed && styles.pressed]}
          >
            <ChevronLeft size={20} color={C.text} />
          </Pressable>
          {last ? (
            <Pressable
              onPress={submit}
              disabled={submitMutation.isPending}
              style={({ pressed }) => [styles.navMain, { backgroundColor: GOOD, opacity: submitMutation.isPending ? 0.6 : 1 }, pressed && styles.pressed]}
            >
              <Text style={styles.primaryText}>{submitMutation.isPending ? 'Handing in…' : 'Hand in'}</Text>
            </Pressable>
          ) : (
            <Pressable
              onPress={() => setCurrent(c => c + 1)}
              style={({ pressed }) => [styles.navMain, { backgroundColor: MATH }, pressed && styles.pressed]}
            >
              <Text style={styles.primaryText}>Next</Text>
              <ChevronRight size={18} color="#fff" />
            </Pressable>
          )}
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 16, paddingBottom: 12, gap: 12 },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  back: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  kicker: { fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.8 },
  title: { fontSize: 17, fontWeight: '800', marginTop: 1 },
  answered: { fontSize: 12, fontWeight: '700' },
  dots: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 2 },
  content: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 24 },
  wordCard: { borderRadius: 22, borderWidth: 1, paddingVertical: 28, paddingHorizontal: 20, alignItems: 'center', gap: 10, marginBottom: 4 },
  shadow: { shadowColor: '#0F172A', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.06, shadowRadius: 14, elevation: 3 },
  ask: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8 },
  word: { fontSize: 28, fontWeight: '900', textAlign: 'center', letterSpacing: -0.4 },
  opt: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1.5, borderRadius: 16, padding: 14 },
  letter: { width: 28, height: 28, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  letterText: { fontSize: 13, fontWeight: '800' },
  optText: { flex: 1, fontSize: 14.5, lineHeight: 20, fontWeight: '500' },
  pressed: { opacity: 0.88, transform: [{ scale: 0.98 }] },
  nav: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  navBack: { width: 50, height: 50, borderRadius: 15, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  navMain: { flex: 1, height: 50, borderRadius: 15, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  result: { paddingHorizontal: 18 },
  resultCard: { alignItems: 'center', borderRadius: 22, borderWidth: 1, paddingVertical: 26, paddingHorizontal: 18, gap: 14 },
  verdict: { fontSize: 14, fontWeight: '700', textAlign: 'center' },
  resultBtns: { alignSelf: 'stretch', gap: 10 },
  primary: { height: 48, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  primaryText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  ghost: { height: 48, borderRadius: 14, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  ghostText: { fontSize: 15, fontWeight: '800' },
});

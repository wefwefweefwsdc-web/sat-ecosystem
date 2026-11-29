import { View, Text, ScrollView, StyleSheet, Pressable } from 'react-native';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CheckCircle, XCircle, ChevronLeft } from 'lucide-react-native';
import { mathVocabService } from '../../../../services/mathVocab';
import { useColors } from '../../../../lib/useColors';
import { useThemeStore } from '../../../../store/theme';
import { ScreenState } from '../../../../components/exam/ScreenState';
import { ScoreRing } from '../../../../components/exam/ScoreRing';
import { FadeIn } from '../../../../components/vocab/FadeIn';
import { MATH } from '../../../../components/vocab/MathUnitRow';

const GOOD = '#10B981';
const BAD = '#EF4444';

export default function MathVocabReviewScreen() {
  const { unitId, attemptId } = useLocalSearchParams<{ unitId: string; attemptId: string }>();
  const router = useRouter();
  const C = useColors();
  const dark = useThemeStore(s => s.isDark);
  const insets = useSafeAreaInsets();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['mv-review', attemptId],
    queryFn: () => mathVocabService.getReview(Number(unitId), Number(attemptId)),
    enabled: !!unitId && !!attemptId,
  });

  if (isLoading) return <ScreenState C={C} loading />;
  if (!data) {
    const detail = (error as any)?.response?.data?.detail;
    return (
      <ScreenState
        C={C}
        message={typeof detail === 'string' ? detail : 'The answers did not load. Check your connection and try again.'}
        onRetry={() => refetch()}
        onBack={() => router.back()}
      />
    );
  }

  // The review lists only the misses, so a perfect score has nothing in it.
  const wrong = data.wrong_answers ?? [];
  const pct = Math.round(data.percentage);

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ flex: 1, backgroundColor: C.bg }}>
        <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
          <Pressable onPress={() => router.back()} hitSlop={10} style={[styles.back, { backgroundColor: C.surfaceAlt }]}>
            <ChevronLeft size={20} color={C.text} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={[styles.kicker, { color: MATH }]}>Math terms quiz</Text>
            <Text style={[styles.title, { color: C.text }]}>Your answers</Text>
          </View>
        </View>

        <ScrollView
          contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 100 }]}
          showsVerticalScrollIndicator={false}
        >
          <FadeIn style={[styles.scoreCard, { backgroundColor: C.surface, borderColor: C.border }]}>
            <ScoreRing pct={pct} color={pct >= 70 ? GOOD : MATH} C={C} size={130} caption={`${data.score_correct} of ${data.score_total} right`} />
          </FadeIn>

          {wrong.length === 0 ? (
            <FadeIn index={1} style={[styles.allCorrect, { backgroundColor: C.surface, borderColor: C.border }]}>
              <CheckCircle size={32} color={GOOD} />
              <Text style={[styles.allTitle, { color: C.text }]}>Every one right</Text>
              <Text style={[styles.allText, { color: C.textSub }]}>Nothing to look at again.</Text>
            </FadeIn>
          ) : (
            <>
              <Text style={[styles.section, { color: C.textSub }]}>
                {wrong.length} {wrong.length === 1 ? 'word' : 'words'} to look at again
              </Text>
              {wrong.map((item, k) => (
                <FadeIn key={item.word_id} index={k + 1} style={[styles.card, { backgroundColor: C.surface, borderColor: C.border }]}>
                  <Text style={[styles.word, { color: C.text }]}>{item.word}</Text>
                  <View style={[styles.ans, { backgroundColor: BAD + (dark ? '22' : '10'), borderColor: BAD + '55' }]}>
                    <XCircle size={15} color={BAD} />
                    <Text style={[styles.ansText, { color: item.your_answer ? C.text : C.textMuted }, !item.your_answer && styles.italic]}>
                      {item.your_answer || 'No answer'}
                    </Text>
                  </View>
                  <View style={[styles.ans, { backgroundColor: GOOD + (dark ? '22' : '10'), borderColor: GOOD + '55' }]}>
                    <CheckCircle size={15} color={GOOD} />
                    <Text style={[styles.ansText, { color: C.text }]}>{item.correct_answer}</Text>
                  </View>
                  {item.example_sentence ? (
                    <View style={[styles.example, { borderLeftColor: MATH }]}>
                      <Text style={[styles.exampleText, { color: C.textSub }]}>“{item.example_sentence}”</Text>
                    </View>
                  ) : null}
                </FadeIn>
              ))}
            </>
          )}
        </ScrollView>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 12 },
  back: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  kicker: { fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.8 },
  title: { fontSize: 18, fontWeight: '800', marginTop: 1 },
  content: { paddingHorizontal: 16, paddingTop: 4, gap: 12 },
  scoreCard: { alignItems: 'center', borderRadius: 20, borderWidth: 1, paddingVertical: 20 },
  allCorrect: { alignItems: 'center', borderRadius: 18, borderWidth: 1, padding: 22, gap: 6 },
  allTitle: { fontSize: 16, fontWeight: '800' },
  allText: { fontSize: 14 },
  section: { fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.8, marginTop: 4 },
  card: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 8 },
  word: { fontSize: 16, fontWeight: '900' },
  ans: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 11, borderWidth: 1, paddingHorizontal: 11, paddingVertical: 9 },
  ansText: { flex: 1, fontSize: 13.5, lineHeight: 19 },
  italic: { fontStyle: 'italic' },
  example: { borderLeftWidth: 3, paddingLeft: 10, marginTop: 2 },
  exampleText: { fontSize: 13, fontStyle: 'italic', lineHeight: 19 },
});

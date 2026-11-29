import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft } from 'lucide-react-native';
import { testsService } from '../../../../../services/tests';
import { useColors } from '../../../../../lib/useColors';
import { useThemeStore } from '../../../../../store/theme';
import { ReviewList, type ReviewItem } from '../../../../../components/exam/ReviewList';
import { ScoreRing } from '../../../../../components/exam/ScoreRing';
import { ScreenState } from '../../../../../components/exam/ScreenState';

/** A unit test's result: the score up top, then every question with the key and the explanation. */
export default function UnitTestReviewScreen() {
  const { courseId, attemptId, fresh } = useLocalSearchParams<{ courseId: string; attemptId: string; fresh?: string }>();
  const router = useRouter();
  const C = useColors();
  const dark = useThemeStore(s => s.isDark);
  const insets = useSafeAreaInsets();

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['ut-review', attemptId],
    queryFn: () => testsService.getReview(Number(attemptId)),
    enabled: !!attemptId,
  });

  const toCourse = () => router.replace({ pathname: '/(student)/courses/[courseId]', params: { courseId: String(courseId) } });

  if (isLoading) return <ScreenState C={C} loading />;
  if (isError || !data) {
    return <ScreenState C={C} message="The results did not load." onRetry={() => refetch()} onBack={toCourse} backLabel="Back to the course" />;
  }

  let n = 0;
  const items: ReviewItem[] = data.modules.flatMap(m => m.questions.map(q => ({
    number: ++n,
    q,
    correct: q.correct_answer ?? [],
    user: q.user_answer,
    // The engine leaves a blank one as null; on a handed-in paper blank is wrong.
    isCorrect: q.is_correct ?? (q.user_answer ? null : false),
    explanation: q.explanation,
  })));
  const { total_correct, total_questions, accuracy } = data.summary;
  const pct = Math.round(accuracy);
  const tone = pct >= 70 ? '#10B981' : pct >= 40 ? '#F59E0B' : '#EF4444';

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <View style={[styles.header, { paddingTop: insets.top + 8, backgroundColor: C.surface, borderBottomColor: C.border }]}>
        <Pressable onPress={toCourse} hitSlop={10} style={[styles.back, { backgroundColor: C.surfaceAlt }]}>
          <ChevronLeft size={20} color={C.text} />
        </Pressable>
        <Text style={[styles.title, { color: C.text }]} numberOfLines={1}>{data.test_title}</Text>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 90, gap: 18 }}>
        <View style={[styles.hero, { backgroundColor: C.surface, borderColor: C.border }]}>
          <Text style={[styles.kicker, { color: C.textSub }]}>{fresh ? 'Unit test handed in' : 'Your result'}</Text>
          <ScoreRing pct={pct} color={tone} C={C} size={150} caption={`${total_correct} of ${total_questions} right`} />
          <Text style={[styles.verdict, { color: tone }]}>
            {pct >= 70 ? 'Strong work. Keep going.' : pct >= 40 ? 'Getting there. Look at the wrong ones below.' : 'Go back over these topics, then try again.'}
          </Text>
        </View>
        <ReviewList items={items} C={C} dark={dark} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  back: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontSize: 17, fontWeight: '800' },
  hero: { alignItems: 'center', borderRadius: 20, borderWidth: 1, paddingVertical: 22, paddingHorizontal: 16, gap: 14 },
  kicker: { fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 1 },
  verdict: { fontSize: 14, fontWeight: '700', textAlign: 'center' },
});

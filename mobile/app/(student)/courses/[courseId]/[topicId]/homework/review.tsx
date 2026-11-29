import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft } from 'lucide-react-native';
import { coursesApi } from '../../../../../../services/courses';
import { useColors } from '../../../../../../lib/useColors';
import { useThemeStore } from '../../../../../../store/theme';
import { ReviewList, type ReviewItem } from '../../../../../../components/exam/ReviewList';
import { ScreenState } from '../../../../../../components/exam/ScreenState';

export default function HomeworkReviewScreen() {
  const { courseId, topicId, attemptId } = useLocalSearchParams<{ courseId: string; topicId: string; attemptId: string }>();
  const router = useRouter();
  const C = useColors();
  const dark = useThemeStore(s => s.isDark);
  const insets = useSafeAreaInsets();

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['hw-review', attemptId],
    queryFn: () => coursesApi.reviewHomework(Number(courseId), Number(topicId), Number(attemptId)),
    enabled: !!attemptId,
  });

  if (isLoading) return <ScreenState C={C} loading />;
  if (isError || !data) {
    return <ScreenState C={C} message="The answers did not load." onRetry={() => refetch()} onBack={() => router.back()} />;
  }

  const items: ReviewItem[] = data.answers.map((a, i) => ({
    number: i + 1,
    q: {
      id: a.question_id,
      question_text: a.question_text,
      question_type: a.question_type,
      question_image_url: a.question_image_url,
      options: a.options,
    },
    correct: a.correct_answer ?? [],
    user: a.user_answer,
    isCorrect: a.is_correct,
    explanation: a.explanation,
  }));
  const pct = Math.round(data.percentage);
  const tone = pct >= 70 ? '#10B981' : pct >= 40 ? '#F59E0B' : '#EF4444';

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <View style={[styles.header, { paddingTop: insets.top + 8, backgroundColor: C.surface, borderBottomColor: C.border }]}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={[styles.back, { backgroundColor: C.surfaceAlt }]}>
          <ChevronLeft size={20} color={C.text} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: C.text }]}>Homework answers</Text>
          <Text style={[styles.sub, { color: C.textSub }]}>{data.score_correct} of {data.score_total} right</Text>
        </View>
        <View style={[styles.pill, { backgroundColor: tone + '22' }]}>
          <Text style={[styles.pillText, { color: tone }]}>{pct}%</Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 90 }}>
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
  title: { fontSize: 17, fontWeight: '800' },
  sub: { fontSize: 12, fontWeight: '600', marginTop: 1 },
  pill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999 },
  pillText: { fontSize: 15, fontWeight: '900' },
});

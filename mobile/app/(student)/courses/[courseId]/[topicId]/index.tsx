import { View, Text, ScrollView, Pressable, StyleSheet, Alert } from 'react-native';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, Check, Play, Lock, ClipboardList, Trophy } from 'lucide-react-native';
import { coursesApi } from '../../../../../services/courses';
import { PLANS_VISIBLE } from '../../../../../lib/plan';
import { useColors } from '../../../../../lib/useColors';
import { ScreenState } from '../../../../../components/exam/ScreenState';
import type { AppColors } from '../../../../../lib/colors';

/** The server samples this many questions from the topic's pool for each homework. */
const HOMEWORK_SIZE = 20;

export default function TopicScreen() {
  const { courseId, topicId } = useLocalSearchParams<{ courseId: string; topicId: string }>();
  const router = useRouter();
  const C = useColors();
  const insets = useSafeAreaInsets();

  const { data: topic, isLoading, isError, refetch } = useQuery({
    queryKey: ['topic', courseId, topicId],
    queryFn: () => coursesApi.getTopic(Number(courseId), Number(topicId)),
  });

  const hasHomework = (topic?.pool_count ?? 0) > 0;
  const { data: attempts = [] } = useQuery({
    queryKey: ['hw-attempts', Number(courseId), Number(topicId)],
    queryFn: () => coursesApi.getHomeworkAttempts(Number(courseId), Number(topicId)),
    enabled: hasHomework,
  });

  const start = useMutation({
    mutationFn: () => coursesApi.startHomework(Number(courseId), Number(topicId)),
    onSuccess: data => router.push({
      pathname: '/(student)/courses/[courseId]/[topicId]/homework',
      params: { courseId: String(courseId), topicId: String(topicId), attemptId: String(data.attempt_id), title: topic?.title ?? '' },
    }),
    onError: (err: any) => {
      if (err?.response?.status === 403 && PLANS_VISIBLE) {
        Alert.alert('Homework is locked', 'Get Standard to do the homework on every topic.', [
          { text: 'Not now', style: 'cancel' },
          { text: 'See Standard', onPress: () => router.push('/(student)/plans') },
        ]);
      } else {
        Alert.alert('Could not start', err?.response?.data?.detail ?? 'Try again in a moment.');
      }
    },
  });

  if (isError && !topic) {
    return <ScreenState C={C} message="This topic did not load." onRetry={() => refetch()} onBack={() => router.back()} />;
  }
  if (isLoading || !topic) return <ScreenState C={C} loading />;

  // `is_locked` is the server's whole answer: the free preview, a paid plan, an enrollment and a
  // teacher group's lesson allowance are all already in it.
  const lessons = topic.lessons ?? [];
  const done = lessons.filter(l => l.is_completed).length;
  const best = attempts.reduce<number | null>((m, a) => (m == null || a.percentage > m ? a.percentage : m), null);
  const firstOpen = lessons.find(l => !l.is_locked && !l.is_completed)?.id;

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ flex: 1, backgroundColor: C.bg }}>
        <View style={[styles.header, { paddingTop: insets.top + 8, backgroundColor: C.surface, borderBottomColor: C.border }]}>
          <View style={styles.headerRow}>
            <Pressable onPress={() => router.back()} hitSlop={10} style={[styles.backBtn, { backgroundColor: C.surfaceAlt }]}>
              <ChevronLeft size={20} color={C.text} />
            </Pressable>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: C.text }]} numberOfLines={2}>{topic.title}</Text>
              <Text style={[styles.sub, { color: C.textSub }]}>
                {done} of {lessons.length} lessons done
              </Text>
            </View>
          </View>
          <View style={[styles.track, { backgroundColor: C.surfaceAlt }]}>
            <View style={[styles.fill, { backgroundColor: '#10B981', width: `${lessons.length ? (done / lessons.length) * 100 : 0}%` }]} />
          </View>
        </View>

        <ScrollView contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 100 }]}>
          <Text style={[styles.section, { color: C.textSub }]}>Lessons</Text>
          {lessons.map((lesson, i) => {
            if (lesson.is_locked) {
              return (
                <Pressable
                  key={lesson.id}
                  style={[styles.row, { backgroundColor: C.surfaceAlt, borderColor: C.border }]}
                  onPress={() => PLANS_VISIBLE && router.push('/(student)/plans')}
                >
                  <View style={[styles.dot, { backgroundColor: C.surface }]}>
                    <Lock size={15} color={C.textMuted} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.rowTitle, { color: C.textMuted }]}>{lesson.title}</Text>
                    <Text style={[styles.lockSub, { color: C.accent }]}>
                      {PLANS_VISIBLE ? 'Unlock with Standard' : 'Not included in your access'}
                    </Text>
                  </View>
                </Pressable>
              );
            }
            const next = lesson.id === firstOpen;
            return (
              <Pressable
                key={lesson.id}
                onPress={() => router.push(`/(student)/courses/${courseId}/${topicId}/lessons/${lesson.id}`)}
                style={({ pressed }) => [
                  styles.row,
                  { backgroundColor: C.surface, borderColor: next ? C.accent : C.border },
                  pressed && styles.pressed,
                ]}
              >
                <View style={[styles.dot, { backgroundColor: lesson.is_completed ? '#10B981' : next ? C.accent : C.surfaceAlt }]}>
                  {lesson.is_completed ? <Check size={15} color="#fff" strokeWidth={3} />
                    : next ? <Play size={13} color="#fff" fill="#fff" />
                    : <Text style={[styles.dotText, { color: C.textSub }]}>{i + 1}</Text>}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.rowTitle, { color: C.text }]}>{lesson.title}</Text>
                  {/* Not `&&`: a 0 here would be a bare string outside <Text>, which throws. */}
                  {lesson.duration_minutes ? (
                    <Text style={[styles.meta, { color: C.textSub }]}>{lesson.duration_minutes} min{next ? ' · up next' : ''}</Text>
                  ) : next ? <Text style={[styles.meta, { color: C.accent }]}>Up next</Text> : null}
                </View>
                <ChevronRight size={18} color={C.textMuted} />
              </Pressable>
            );
          })}

          {hasHomework ? (
            <HomeworkCard
              C={C}
              count={Math.min(HOMEWORK_SIZE, topic.pool_count)}
              best={best}
              tries={attempts.length}
              locked={topic.is_paywall_locked === true}
              starting={start.isPending}
              onStart={() => start.mutate()}
              onReview={attempts.length ? () => router.push({
                pathname: '/(student)/courses/[courseId]/[topicId]/homework/review',
                params: { courseId: String(courseId), topicId: String(topicId), attemptId: String(attempts[0].attempt_id) },
              }) : undefined}
            />
          ) : null}
        </ScrollView>
      </View>
    </>
  );
}

function HomeworkCard({
  C, count, best, tries, locked, starting, onStart, onReview,
}: {
  C: AppColors; count: number; best: number | null; tries: number; locked: boolean;
  starting: boolean; onStart: () => void; onReview?: () => void;
}) {
  const passed = best != null && best >= 70;
  const tone = best == null ? C.accent : passed ? '#10B981' : '#F59E0B';
  return (
    <View style={[styles.hw, { backgroundColor: C.surface, borderColor: passed ? '#10B981' : C.border }]}>
      <View style={styles.hwHead}>
        <View style={[styles.hwIcon, { backgroundColor: passed ? '#10B98122' : C.accentSoft }]}>
          {passed ? <Trophy size={20} color="#10B981" /> : <ClipboardList size={20} color={C.accent} />}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.hwTitle, { color: C.text }]}>Homework</Text>
          <Text style={[styles.meta, { color: C.textSub }]}>{count} questions · 70% passes</Text>
        </View>
        {best != null ? (
          <View style={[styles.best, { backgroundColor: tone + '22' }]}>
            <Text style={[styles.bestText, { color: tone }]}>Best {Math.round(best)}%</Text>
          </View>
        ) : null}
      </View>
      {locked ? (
        <View style={[styles.hwBtn, { backgroundColor: C.surfaceAlt }]}>
          <Lock size={15} color={C.textMuted} />
          <Text style={[styles.hwBtnText, { color: C.textMuted }]}>Locked</Text>
        </View>
      ) : (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Pressable
            onPress={onStart}
            disabled={starting}
            style={({ pressed }) => [styles.hwBtn, { flex: 1, backgroundColor: C.accent, opacity: starting ? 0.6 : pressed ? 0.85 : 1 }]}
          >
            <Text style={styles.hwBtnText}>{starting ? 'Starting…' : tries ? 'Try again' : 'Start homework'}</Text>
          </Pressable>
          {onReview ? (
            <Pressable
              onPress={onReview}
              style={({ pressed }) => [styles.hwBtn, styles.hwGhost, { borderColor: C.border, opacity: pressed ? 0.7 : 1 }]}
            >
              <Text style={[styles.hwBtnText, { color: C.text }]}>Last answers</Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 16, paddingBottom: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  backBtn: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 18, fontWeight: '800' },
  sub: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  track: { height: 5, borderRadius: 3, marginTop: 12, overflow: 'hidden' },
  fill: { height: 5, borderRadius: 3 },
  list: { padding: 16, gap: 10 },
  section: { fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 2 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, padding: 14, borderWidth: 1,
  },
  pressed: { opacity: 0.85, transform: [{ scale: 0.99 }] },
  dot: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  dotText: { fontSize: 13, fontWeight: '800' },
  rowTitle: { fontSize: 15, fontWeight: '700' },
  meta: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  lockSub: { fontSize: 12, fontWeight: '700', marginTop: 2 },
  hw: { marginTop: 14, borderRadius: 18, borderWidth: 1.5, padding: 16, gap: 14 },
  hwHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  hwIcon: { width: 42, height: 42, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  hwTitle: { fontSize: 16, fontWeight: '800' },
  best: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  bestText: { fontSize: 12, fontWeight: '800' },
  hwBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderRadius: 13, paddingVertical: 13, paddingHorizontal: 14,
  },
  hwGhost: { borderWidth: 1 },
  hwBtnText: { color: '#fff', fontSize: 14, fontWeight: '800' },
});

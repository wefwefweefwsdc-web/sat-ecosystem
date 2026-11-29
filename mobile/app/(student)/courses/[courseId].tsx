import { View, Text, ScrollView, Pressable, StyleSheet, Alert } from 'react-native';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, Lock, Flag, Timer, CheckCircle2 } from 'lucide-react-native';
import { coursesApi } from '../../../services/courses';
import { testsService } from '../../../services/tests';
import { PLANS_VISIBLE } from '../../../lib/plan';
import { useColors } from '../../../lib/useColors';
import { ScreenState } from '../../../components/exam/ScreenState';
import type { AppColors } from '../../../lib/colors';
import type { StudentUnitTest, TopicSummary } from '../../../types/courses';

/**
 * Only the paywall closes a topic in the app. The website's "score 70% on the previous homework"
 * gate is not applied here, so a pupil on the phone is never stuck behind it.
 */
const isLocked = (topic: TopicSummary) => topic.is_paywall_locked === true;

const GREEN = '#10B981';
const AMBER = '#F59E0B';

export default function CourseDetailScreen() {
  const { courseId } = useLocalSearchParams<{ courseId: string }>();
  const router = useRouter();
  const C = useColors();
  const insets = useSafeAreaInsets();

  const { data: course, isLoading, isError, refetch } = useQuery({
    queryKey: ['course', courseId],
    queryFn: () => coursesApi.getCourse(Number(courseId)),
  });

  const startTest = useMutation({
    mutationFn: (ut: StudentUnitTest) =>
      ut.in_progress_attempt_id
        ? Promise.resolve({ id: ut.in_progress_attempt_id, ut })
        : testsService.startAttempt(ut.id).then(a => ({ id: a.id, ut })),
    onSuccess: ({ id, ut }) => router.push({
      pathname: '/(student)/courses/[courseId]/unit-test/[attemptId]',
      params: { courseId: String(courseId), attemptId: String(id), title: ut.title },
    }),
    onError: (err: any) => Alert.alert('Could not start', err?.response?.data?.detail ?? 'Try again in a moment.'),
  });

  if (isError && !course) {
    return <ScreenState C={C} message="This course did not load." onRetry={() => refetch()} onBack={() => router.back()} />;
  }
  if (isLoading || !course) return <ScreenState C={C} loading />;

  // Each unit test sits after the topic it closes, numbered in course order.
  const tests = course.unit_tests ?? [];
  const numberOf = new Map(tests.map((t, i) => [t.id, i + 1]));
  const topicIds = new Set(course.topics.map(t => t.id));
  const strays = tests.filter(t => !topicIds.has(t.topic_id));

  const unitCard = (ut: StudentUnitTest) => (
    <UnitTestCard
      key={`ut-${ut.id}`}
      ut={ut}
      n={numberOf.get(ut.id) ?? 0}
      C={C}
      busy={startTest.isPending && startTest.variables?.id === ut.id}
      onStart={() => startTest.mutate(ut)}
      onResults={ut.best ? () => router.push({
        pathname: '/(student)/courses/[courseId]/unit-test/review',
        params: { courseId: String(courseId), attemptId: String(ut.best!.attempt_id) },
      }) : undefined}
    />
  );

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <ScrollView style={{ flex: 1, backgroundColor: C.bg }} contentContainerStyle={{ paddingBottom: insets.bottom + 100 }}>
        <View style={[styles.hero, { backgroundColor: course.cover_color, paddingTop: insets.top + 12 }]}>
          <Pressable onPress={() => router.back()} hitSlop={10} style={styles.back}>
            <ChevronLeft size={22} color="#fff" />
          </Pressable>
          <Text style={styles.heroTitle}>{course.title}</Text>
          {course.description ? <Text style={styles.heroDesc} numberOfLines={3}>{course.description}</Text> : null}
          <View style={styles.heroChips}>
            <View style={styles.heroChip}><Text style={styles.heroChipText}>{course.topics.length} topics</Text></View>
            {tests.length ? (
              <View style={styles.heroChip}><Text style={styles.heroChipText}>{tests.length} unit tests</Text></View>
            ) : null}
          </View>
        </View>

        {/* Not unlocked: lead to the Standard paywall (store price, Apple/Google billing). */}
        {!course.is_enrolled && PLANS_VISIBLE ? (
          <Pressable
            style={[styles.gate, { backgroundColor: C.accentSoft, borderColor: C.border }]}
            onPress={() => router.push('/(student)/plans')}
          >
            <Text style={[styles.gateText, { color: C.text }]}>The first lessons are free. Get Standard to open the whole course.</Text>
            <Text style={[styles.gateCta, { color: C.accent }]}>See Standard →</Text>
          </Pressable>
        ) : null}

        <View style={styles.topics}>
          {course.topics.map((topic, idx) => {
            const locked = isLocked(topic);
            const hw = topic.homework_best_pct;
            return (
              <View key={topic.id} style={{ gap: 10 }}>
                <Pressable
                  onPress={() => (locked
                    ? PLANS_VISIBLE && router.push('/(student)/plans')
                    : router.push(`/(student)/courses/${courseId}/${topic.id}`))}
                  style={({ pressed }) => [
                    styles.topic,
                    { backgroundColor: locked ? C.surfaceAlt : C.surface, borderColor: C.border },
                    pressed && !locked && styles.pressed,
                  ]}
                >
                  <View style={[styles.num, { backgroundColor: locked ? C.surface : course.cover_color }]}>
                    {locked ? <Lock size={14} color={C.textMuted} /> : <Text style={styles.numText}>{idx + 1}</Text>}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.topicTitle, { color: locked ? C.textMuted : C.text }]}>{topic.title}</Text>
                    <Text style={[styles.topicMeta, { color: locked ? C.accent : C.textSub }]}>
                      {locked
                        ? (PLANS_VISIBLE ? 'Unlock with Standard' : 'Not included in your access')
                        : `${topic.lesson_count} lessons${topic.pool_count > 0 ? ' · homework' : ''}`}
                    </Text>
                  </View>
                  {!locked && hw != null ? (
                    <View style={[styles.hwPill, { backgroundColor: (hw >= 70 ? GREEN : AMBER) + '22' }]}>
                      <Text style={[styles.hwPillText, { color: hw >= 70 ? GREEN : AMBER }]}>{hw}%</Text>
                    </View>
                  ) : null}
                  {!locked ? <ChevronRight size={18} color={C.textMuted} /> : null}
                </Pressable>
                {tests.filter(t => t.topic_id === topic.id).map(unitCard)}
              </View>
            );
          })}
          {strays.map(unitCard)}
        </View>
      </ScrollView>
    </>
  );
}

/** A checkpoint between topics: set apart by its colour and a flag, so it never reads as a topic. */
function UnitTestCard({
  ut, n, C, busy, onStart, onResults,
}: {
  ut: StudentUnitTest; n: number; C: AppColors; busy: boolean; onStart: () => void; onResults?: () => void;
}) {
  const locked = !ut.is_accessible;
  const done = ut.best != null;
  const color = locked ? C.textMuted : done ? GREEN : '#7C3AED';
  const label = ut.in_progress_attempt_id ? 'Continue' : done ? 'Retake' : 'Start';
  const minutes = ut.time_limit_minutes;

  return (
    <View
      style={[
        styles.ut,
        { borderColor: color, backgroundColor: locked ? C.surfaceAlt : color + '12' },
        locked && { borderStyle: 'dashed' },
      ]}
    >
      <View style={styles.utHead}>
        <View style={[styles.utIcon, { backgroundColor: locked ? C.surface : color }]}>
          {locked ? <Lock size={16} color={C.textMuted} /> : done ? <CheckCircle2 size={18} color="#fff" /> : <Flag size={16} color="#fff" />}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.utKicker, { color }]}>Unit test {n}</Text>
          <Text style={[styles.utTitle, { color: locked ? C.textMuted : C.text }]} numberOfLines={2}>{ut.title}</Text>
        </View>
        {done ? (
          <View style={[styles.hwPill, { backgroundColor: GREEN + '22' }]}>
            <Text style={[styles.hwPillText, { color: GREEN }]}>Best {Math.round(ut.best!.pct)}%</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.utMetaRow}>
        <Text style={[styles.utMeta, { color: C.textSub }]}>{ut.question_count} questions</Text>
        {minutes ? (
          <View style={styles.utMetaItem}>
            <Timer size={13} color={C.textSub} />
            <Text style={[styles.utMeta, { color: C.textSub }]}>{minutes} min</Text>
          </View>
        ) : null}
      </View>

      {locked ? (
        <Text style={[styles.utLocked, { color: C.textSub }]}>{ut.locked_reason || 'Finish the lessons before it to open this test.'}</Text>
      ) : (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Pressable
            onPress={onStart}
            disabled={busy}
            style={({ pressed }) => [styles.utBtn, { flex: 1, backgroundColor: color, opacity: busy ? 0.6 : pressed ? 0.85 : 1 }]}
          >
            <Text style={styles.utBtnText}>{busy ? 'Opening…' : label}</Text>
          </Pressable>
          {onResults ? (
            <Pressable
              onPress={onResults}
              style={({ pressed }) => [styles.utBtn, styles.utGhost, { borderColor: C.border, backgroundColor: C.surface, opacity: pressed ? 0.7 : 1 }]}
            >
              <Text style={[styles.utBtnText, { color: C.text }]}>See results</Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { paddingHorizontal: 20, paddingBottom: 24 },
  back: {
    width: 38, height: 38, borderRadius: 19, backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center', justifyContent: 'center', marginBottom: 18,
  },
  heroTitle: { fontSize: 26, fontWeight: '900', color: '#fff', letterSpacing: -0.4 },
  heroDesc: { fontSize: 14, lineHeight: 20, color: 'rgba(255,255,255,0.85)', marginTop: 6 },
  heroChips: { flexDirection: 'row', gap: 8, marginTop: 14 },
  heroChip: { backgroundColor: 'rgba(255,255,255,0.18)', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5 },
  heroChipText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  gate: { marginHorizontal: 16, marginTop: 16, padding: 14, borderRadius: 14, borderWidth: 1 },
  gateText: { fontSize: 14, fontWeight: '600', textAlign: 'center' },
  gateCta: { fontSize: 14, fontWeight: '800', textAlign: 'center', marginTop: 8 },
  topics: { padding: 16, gap: 10 },
  topic: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 16, borderWidth: 1 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.99 }] },
  num: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  numText: { color: '#fff', fontWeight: '900', fontSize: 14 },
  topicTitle: { fontSize: 15, fontWeight: '700' },
  topicMeta: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  hwPill: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999 },
  hwPillText: { fontSize: 12, fontWeight: '800' },
  ut: { borderWidth: 1.5, borderRadius: 18, padding: 14, gap: 10, marginLeft: 18 },
  utHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  utIcon: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  utKicker: { fontSize: 11, fontWeight: '900', textTransform: 'uppercase', letterSpacing: 1 },
  utTitle: { fontSize: 15, fontWeight: '800', marginTop: 1 },
  utMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  utMetaItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  utMeta: { fontSize: 12, fontWeight: '700' },
  utLocked: { fontSize: 13, fontWeight: '600', lineHeight: 18 },
  utBtn: { alignItems: 'center', justifyContent: 'center', borderRadius: 12, paddingVertical: 12, paddingHorizontal: 14 },
  utGhost: { borderWidth: 1 },
  utBtnText: { color: '#fff', fontSize: 14, fontWeight: '800' },
});

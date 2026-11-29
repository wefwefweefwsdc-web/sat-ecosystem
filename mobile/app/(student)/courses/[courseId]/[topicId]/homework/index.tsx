import { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet, Alert, ScrollView } from 'react-native';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RotateCcw, ListChecks, ArrowLeft } from 'lucide-react-native';
import { coursesApi } from '../../../../../../services/courses';
import { useColors } from '../../../../../../lib/useColors';
import { useThemeStore } from '../../../../../../store/theme';
import { examDraft } from '../../../../../../lib/examDraft';
import { QuestionRunner } from '../../../../../../components/exam/QuestionRunner';
import { ScoreRing } from '../../../../../../components/exam/ScoreRing';
import { ScreenState } from '../../../../../../components/exam/ScreenState';
import type { HomeworkSubmitResponse } from '../../../../../../types/courses';

const PASS = 70;

export default function HomeworkScreen() {
  const { courseId, topicId, attemptId, title } = useLocalSearchParams<{
    courseId: string; topicId: string; attemptId: string; title?: string;
  }>();
  // A tab screen keeps its state when only the params change, so a retake must start clean.
  return <Homework key={attemptId} courseId={Number(courseId)} topicId={Number(topicId)} attemptId={Number(attemptId)} title={title} />;
}

function Homework({ courseId, topicId, attemptId, title }: {
  courseId: number; topicId: number; attemptId: number; title?: string;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const C = useColors();
  const dark = useThemeStore(s => s.isDark);
  const insets = useSafeAreaInsets();
  const draftKey = `hw-${attemptId}`;

  const [answers, setAnswers] = useState<Record<number, string | null>>({});
  const [result, setResult] = useState<HomeworkSubmitResponse | null>(null);

  useEffect(() => {
    examDraft.load<Record<number, string | null>>(draftKey).then(saved => {
      if (saved) setAnswers(a => ({ ...saved, ...a }));
    });
  }, [draftKey]);

  const { data: questions = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['hw-questions', attemptId],
    queryFn: () => coursesApi.getHomeworkQuestions(courseId, topicId, attemptId),
    enabled: !!attemptId,
  });

  const submit = useMutation({
    mutationFn: () => coursesApi.submitHomework(
      courseId, topicId, attemptId,
      questions.map(q => ({ question_id: q.id, answer: answers[q.id] ?? null })),
    ),
    onSuccess: data => {
      examDraft.clear(draftKey);
      setResult(data);
      qc.invalidateQueries({ queryKey: ['hw-attempts', courseId, topicId] });
      qc.invalidateQueries({ queryKey: ['topic', String(courseId), String(topicId)] });
      qc.invalidateQueries({ queryKey: ['course', String(courseId)] });
    },
    onError: () => Alert.alert('Not handed in', 'Check your connection and try again. Your answers are still here.'),
  });

  const retake = useMutation({
    mutationFn: () => coursesApi.startHomework(courseId, topicId),
    onSuccess: data => router.replace({
      pathname: '/(student)/courses/[courseId]/[topicId]/homework',
      params: { courseId: String(courseId), topicId: String(topicId), attemptId: String(data.attempt_id), title: title ?? '' },
    }),
    onError: () => Alert.alert('Could not start', 'Try again in a moment.'),
  });

  const setAnswer = (qid: number, v: string | null) => {
    setAnswers(prev => {
      const next = { ...prev, [qid]: v };
      examDraft.save(draftKey, next);
      return next;
    });
  };

  const leave = () => {
    const answered = Object.values(answers).filter(v => v != null && v !== '').length;
    if (answered === 0) return router.back();
    Alert.alert('Leave the homework?', 'It is not handed in yet. Starting again later gives you new questions.', [
      { text: 'Stay', style: 'cancel' },
      { text: 'Leave', style: 'destructive', onPress: () => router.back() },
    ]);
  };

  if (result) {
    const pct = Math.round(result.percentage);
    const passed = pct >= PASS;
    const tone = passed ? '#10B981' : pct >= 40 ? '#F59E0B' : '#EF4444';
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: C.bg }}
        contentContainerStyle={[styles.result, { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 24 }]}
      >
        <Text style={[styles.kicker, { color: C.textSub }]}>Homework handed in</Text>
        {title ? <Text style={[styles.resultTitle, { color: C.text }]} numberOfLines={2}>{title}</Text> : null}
        <View style={{ marginVertical: 24 }}>
          <ScoreRing pct={pct} color={tone} C={C} caption={`${result.score_correct} of ${result.score_total} right`} />
        </View>
        <View style={[styles.verdict, { backgroundColor: tone + '1A' }]}>
          <Text style={[styles.verdictText, { color: tone }]}>
            {passed ? 'Passed. Well done!' : `${PASS}% passes. Look at what went wrong, then try again.`}
          </Text>
        </View>

        <View style={{ width: '100%', gap: 10, marginTop: 28 }}>
          <Pressable
            onPress={() => router.replace({
              pathname: '/(student)/courses/[courseId]/[topicId]/homework/review',
              params: { courseId: String(courseId), topicId: String(topicId), attemptId: String(attemptId) },
            })}
            style={({ pressed }) => [styles.btn, { backgroundColor: C.accent, opacity: pressed ? 0.85 : 1 }]}
          >
            <ListChecks size={18} color="#fff" />
            <Text style={styles.btnText}>See my answers</Text>
          </Pressable>
          <Pressable
            onPress={() => retake.mutate()}
            disabled={retake.isPending}
            style={({ pressed }) => [styles.btn, styles.outline, { borderColor: C.border, backgroundColor: C.surface, opacity: retake.isPending ? 0.6 : pressed ? 0.8 : 1 }]}
          >
            <RotateCcw size={17} color={C.text} />
            <Text style={[styles.btnText, { color: C.text }]}>{retake.isPending ? 'Starting…' : 'Try again with new questions'}</Text>
          </Pressable>
          <Pressable onPress={() => router.back()} style={styles.link} hitSlop={8}>
            <ArrowLeft size={16} color={C.textSub} />
            <Text style={[styles.linkText, { color: C.textSub }]}>Back to the topic</Text>
          </Pressable>
        </View>
      </ScrollView>
    );
  }

  if (isLoading) return <ScreenState C={C} loading />;
  if (isError && questions.length === 0) {
    return <ScreenState C={C} message="The homework questions did not load." onRetry={() => refetch()} onBack={() => router.back()} backLabel="Back to the topic" />;
  }
  if (questions.length === 0) {
    return <ScreenState C={C} message="This homework has no questions yet." onBack={() => router.back()} backLabel="Back to the topic" />;
  }

  return (
    <QuestionRunner
      title={title || 'Homework'}
      questions={questions}
      answers={answers}
      onAnswer={setAnswer}
      onSubmit={() => submit.mutate()}
      submitting={submit.isPending}
      onClose={leave}
      submitLabel="Hand in"
    />
  );
}

const styles = StyleSheet.create({
  result: { alignItems: 'center', paddingHorizontal: 24 },
  kicker: { fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 1 },
  resultTitle: { fontSize: 22, fontWeight: '900', textAlign: 'center', marginTop: 6 },
  verdict: { borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12 },
  verdictText: { fontSize: 14, fontWeight: '700', textAlign: 'center' },
  btn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    borderRadius: 14, paddingVertical: 15,
  },
  outline: { borderWidth: 1 },
  btnText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  link: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10 },
  linkText: { fontSize: 14, fontWeight: '700' },
});

import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { testsService } from '../../../../../services/tests';
import { useColors } from '../../../../../lib/useColors';
import { examDraft } from '../../../../../lib/examDraft';
import { QuestionRunner, Countdown } from '../../../../../components/exam/QuestionRunner';
import { ScreenState } from '../../../../../components/exam/ScreenState';

interface Draft {
  startedAt: number;
  /** null: the test has no clock. */
  deadline: number | null;
  answers: Record<number, string | null>;
}

export default function UnitTestScreen() {
  const { courseId, attemptId, title } = useLocalSearchParams<{ courseId: string; attemptId: string; title?: string }>();
  return <UnitTest key={attemptId} courseId={Number(courseId)} attemptId={Number(attemptId)} title={title} />;
}

/**
 * A course unit test in the app: one timed module from the attempts engine. The server sends no
 * time left, so the deadline is fixed on this phone the first time the module opens and kept with
 * the answers, which is what lets a pupil close the app and come back to the same clock.
 */
function UnitTest({ courseId, attemptId, title }: { courseId: number; attemptId: number; title?: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  const C = useColors();
  const [draft, setDraft] = useState<Draft | null>(null);
  const draftRef = useRef<Draft | null>(null);
  draftRef.current = draft;

  const { data: mod, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['ut-module', attemptId],
    queryFn: () => testsService.getCurrentModule(attemptId),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  const key = mod ? `ut-${attemptId}-${mod.id}` : null;

  useEffect(() => {
    if (!mod || !key) return;
    let alive = true;
    examDraft.load<Draft>(key).then(saved => {
      if (!alive) return;
      const now = Date.now();
      const next: Draft = saved ?? {
        startedAt: now,
        deadline: mod.time_limit_minutes > 0 ? now + mod.time_limit_minutes * 60_000 : null,
        answers: {},
      };
      if (!saved) examDraft.save(key, next);
      setDraft(next);
    });
    return () => { alive = false; };
  }, [mod, key]);

  const submit = useMutation({
    mutationFn: () => {
      const d = draftRef.current!;
      const limit = (mod?.time_limit_minutes ?? 0) * 60;
      const spent = Math.round((Date.now() - d.startedAt) / 1000);
      return testsService.submitModule(attemptId, {
        module_id: mod!.id,
        answers: mod!.questions.map(q => ({ question_id: q.id, answer: d.answers[q.id] ?? null })),
        time_spent_seconds: Math.max(0, limit > 0 ? Math.min(spent, limit) : spent),
      });
    },
    onSuccess: res => {
      if (key) examDraft.clear(key);
      qc.invalidateQueries({ queryKey: ['course', String(courseId)] });
      if (!res.test_completed && res.next_module_id) {
        // A unit test is one module; should a second ever come, it opens in place.
        setDraft(null);
        qc.removeQueries({ queryKey: ['ut-module', attemptId] });
        refetch();
        return;
      }
      router.replace({
        pathname: '/(student)/courses/[courseId]/unit-test/review',
        params: { courseId: String(courseId), attemptId: String(attemptId), fresh: '1' },
      });
    },
    onError: () => Alert.alert('Not handed in', 'Check your connection and press Hand in again. Your answers are kept.'),
  });

  const onExpire = useCallback(() => {
    if (submit.isPending || submit.isSuccess) return;
    Alert.alert('Time is up', 'Your answers are being handed in.');
    submit.mutate();
  }, [submit]);

  const setAnswer = (qid: number, v: string | null) => {
    setDraft(d => {
      if (!d) return d;
      const next = { ...d, answers: { ...d.answers, [qid]: v } };
      if (key) examDraft.save(key, next);
      return next;
    });
  };

  const leave = () => {
    Alert.alert(
      'Leave the unit test?',
      draft?.deadline ? 'The clock keeps running. Come back before it ends to finish.' : 'Your answers are kept on this phone.',
      [
        { text: 'Stay', style: 'cancel' },
        { text: 'Leave', style: 'destructive', onPress: () => router.back() },
      ],
    );
  };

  if (isError) {
    const status = (error as any)?.response?.status;
    // 404/400: the sitting is over (handed in on another device, or time ran out there).
    if (status === 404 || status === 400) {
      return (
        <ScreenState
          C={C}
          message="This unit test is already handed in."
          retryLabel="See results"
          onRetry={() => router.replace({
            pathname: '/(student)/courses/[courseId]/unit-test/review',
            params: { courseId: String(courseId), attemptId: String(attemptId) },
          })}
          onBack={() => router.back()}
        />
      );
    }
    return <ScreenState C={C} message="The unit test did not load." onRetry={() => refetch()} onBack={() => router.back()} />;
  }
  if (isLoading || !mod || !draft) return <ScreenState C={C} loading />;
  if (mod.questions.length === 0) {
    return <ScreenState C={C} message="This unit test has no questions yet." onBack={() => router.back()} />;
  }

  return (
    <QuestionRunner
      title={title || 'Unit test'}
      questions={mod.questions}
      answers={draft.answers}
      onAnswer={setAnswer}
      onSubmit={() => submit.mutate()}
      submitting={submit.isPending}
      onClose={leave}
      submitLabel="Hand in"
      headerRight={draft.deadline ? <Countdown deadline={draft.deadline} onExpire={onExpire} /> : undefined}
    />
  );
}

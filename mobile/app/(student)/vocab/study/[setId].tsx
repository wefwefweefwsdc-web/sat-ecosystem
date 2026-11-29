import { useRevisionVisit } from '../../../../store/revision';
import { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, Animated } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, Check, X, RotateCcw, Layers } from 'lucide-react-native';
import { vocabularyService } from '../../../../services/vocabulary';
import { useColors } from '../../../../lib/useColors';
import { useThemeStore } from '../../../../store/theme';
import { ScreenState } from '../../../../components/exam/ScreenState';
import { ScoreRing } from '../../../../components/exam/ScoreRing';
import { FlashDeck } from '../../../../components/vocab/FlashDeck';
import { Segmented } from '../../../../components/vocab/Segmented';
import { FadeIn } from '../../../../components/vocab/FadeIn';
import type { AppColors } from '../../../../lib/colors';
import type { VocabularyWord } from '../../../../types/vocabulary';

type Mode = 'flashcards' | 'learn';
const LETTERS = ['A', 'B', 'C', 'D'];
const GOOD = '#10B981';
const BAD = '#EF4444';

export default function VocabStudyScreen() {
  const { setId } = useLocalSearchParams<{ setId: string }>();
  // This tab screen stays mounted between visits. Keying on the set gives every set its own card
  // index, mastered list and learn round, instead of carrying over the last set's.
  return <SetStudy key={setId} setId={setId} />;
}

function SetStudy({ setId }: { setId: string }) {
  const router = useRouter();
  const C = useColors();
  const dark = useThemeStore(s => s.isDark);
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<Mode>('flashcards');
  const [mastered, setMastered] = useState<Set<number>>(new Set());
  const [round, setRound] = useState(0);

  const { data: set, isPending, error, refetch } = useQuery({
    queryKey: ['vocab-set', setId],
    queryFn: () => vocabularyService.getSet(Number(setId)),
  });

  useRevisionVisit(set?.title, `/(student)/vocab/study/${setId}`, 'words');

  if (isPending) return <ScreenState C={C} loading />;
  if (!set) {
    const detail = (error as any)?.response?.data?.detail;
    return (
      <ScreenState
        C={C}
        message={typeof detail === 'string' ? detail : 'This set did not load. Check your connection and try again.'}
        onRetry={() => refetch()}
        onBack={() => router.back()}
      />
    );
  }
  if (set.words.length === 0) {
    return <ScreenState C={C} message="This set has no words yet." onBack={() => router.back()} />;
  }

  const master = (id: number) => {
    setMastered(m => new Set(m).add(id));
    vocabularyService.updateProgress(set.id, { [String(id)]: true }).catch(() => {});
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
              <Text style={[styles.title, { color: C.text }]} numberOfLines={1}>{set.title}</Text>
              <Text style={[styles.sub, { color: C.textSub }]}>{set.words.length} words</Text>
            </View>
          </View>
          <Segmented<Mode>
            options={[{ value: 'flashcards', label: 'Cards' }, { value: 'learn', label: 'Quick test' }]}
            value={mode}
            onChange={setMode}
            C={C}
            dark={dark}
          />
        </View>

        {/* Both stay mounted, so switching back keeps your place in each. */}
        <View style={[styles.body, { paddingBottom: insets.bottom + 14 }, mode !== 'flashcards' && styles.hidden]}>
          <FlashDeck words={set.words} C={C} dark={dark} accent={C.accent} mastered={mastered} onMaster={master} />
        </View>
        <View style={[{ flex: 1 }, mode !== 'learn' && styles.hidden]}>
          <LearnRound
            key={round}
            words={set.words}
            C={C}
            dark={dark}
            bottom={insets.bottom}
            // Counts towards the homework rating (a set passes at 70%). Best effort.
            onFinish={(right, total) => { vocabularyService.submitQuizResult(set.id, right, total).catch(() => {}); }}
            onAgain={() => setRound(r => r + 1)}
            onCards={() => setMode('flashcards')}
          />
        </View>
      </View>
    </>
  );
}

function shuffle<T>(a: T[]): T[] {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

/** One pass over the set in a new order: pick the meaning of each word from four. */
function LearnRound({ words, C, dark, bottom, onFinish, onAgain, onCards }: {
  words: VocabularyWord[]; C: AppColors; dark: boolean; bottom: number;
  onFinish: (right: number, total: number) => void; onAgain: () => void; onCards: () => void;
}) {
  const order = useMemo(() => shuffle(words), [words]);
  const [i, setI] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [correct, setCorrect] = useState(0);
  const [missed, setMissed] = useState<VocabularyWord[]>([]);
  const [done, setDone] = useState(false);
  const shake = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  // Drawn once per card. Definitions are deduped so that two words sharing one can't put a second
  // right answer on the card.
  const options = useMemo(() => {
    const current = order[i];
    if (!current) return [];
    const others = Array.from(new Set(words.map(w => w.definition))).filter(d => d !== current.definition);
    return shuffle([...shuffle(others).slice(0, 3), current.definition]);
  }, [order, i, words]);

  const n = order.length;
  const w = order[i];

  if (done) {
    const pct = Math.round((correct / n) * 100);
    const tone = pct >= 70 ? GOOD : pct >= 40 ? '#F59E0B' : BAD;
    return (
      <ScrollView contentContainerStyle={[styles.result, { paddingBottom: bottom + 24 }]}>
        <FadeIn style={[styles.resultCard, { backgroundColor: C.surface, borderColor: C.border }]}>
          <ScoreRing pct={pct} color={tone} C={C} size={150} caption={`${correct} of ${n} right`} />
          <Text style={[styles.verdict, { color: tone }]}>
            {pct === 100 ? 'Every one right.' : pct >= 70 ? 'Passed. 70% or more counts the set.' : 'Sets pass at 70%. One more go?'}
          </Text>
          <View style={styles.resultBtns}>
            <Pressable onPress={onAgain} style={({ pressed }) => [styles.primary, { backgroundColor: C.accent }, pressed && styles.pressed]}>
              <RotateCcw size={16} color="#fff" />
              <Text style={styles.primaryText}>Go again</Text>
            </Pressable>
            <Pressable onPress={onCards} style={({ pressed }) => [styles.ghost, { borderColor: C.border }, pressed && styles.pressed]}>
              <Layers size={16} color={C.text} />
              <Text style={[styles.ghostText, { color: C.text }]}>Cards</Text>
            </Pressable>
          </View>
        </FadeIn>

        {missed.length ? (
          <View style={{ gap: 8 }}>
            <Text style={[styles.section, { color: C.textSub }]}>Look at these again</Text>
            {missed.map((m, k) => (
              <FadeIn key={m.id} index={k + 2} style={[styles.missed, { backgroundColor: C.surface, borderColor: C.border }]}>
                <Text style={[styles.missedWord, { color: C.text }]}>{m.word}</Text>
                <Text style={[styles.missedDef, { color: C.textSub }]}>{m.definition}</Text>
              </FadeIn>
            ))}
          </View>
        ) : null}
      </ScrollView>
    );
  }

  if (!w) return null;

  const answer = (opt: string) => {
    if (selected) return;
    setSelected(opt);
    const right = opt === w.definition;
    const final = correct + (right ? 1 : 0);
    if (right) setCorrect(final);
    else {
      setMissed(m => [...m, w]);
      Animated.sequence([8, -8, 6, -6, 0].map(v =>
        Animated.timing(shake, { toValue: v, duration: 55, useNativeDriver: true }))).start();
    }
    // A wrong pick stays up longer, so the right meaning can be read.
    timer.current = setTimeout(() => {
      if (i + 1 >= n) {
        setDone(true);
        onFinish(final, n);
      } else {
        setI(i + 1);
        setSelected(null);
      }
    }, right ? 750 : 1500);
  };

  return (
    <ScrollView contentContainerStyle={[styles.learn, { paddingBottom: bottom + 24 }]} showsVerticalScrollIndicator={false}>
      <View style={styles.learnTop}>
        <Text style={[styles.counter, { color: C.textSub }]}>
          <Text style={{ color: C.text, fontWeight: '800' }}>{i + 1}</Text> / {n}
        </Text>
        <View style={[styles.score, { backgroundColor: GOOD + '1F' }]}>
          <Check size={13} color={GOOD} strokeWidth={3} />
          <Text style={[styles.scoreText, { color: GOOD }]}>{correct}</Text>
        </View>
      </View>
      <View style={[styles.track, { backgroundColor: C.surfaceAlt }]}>
        <View style={[styles.fill, { backgroundColor: C.accent, width: `${((i + (selected ? 1 : 0)) / n) * 100}%` }]} />
      </View>

      <FadeIn key={w.id} style={{ gap: 12 }}>
        <View style={[styles.wordCard, { backgroundColor: C.surface, borderColor: C.border }, !dark && styles.shadow]}>
          <Text style={[styles.ask, { color: C.textMuted }]}>What does this mean?</Text>
          <Text style={[styles.word, { color: C.text }]}>{w.word}</Text>
          {w.part_of_speech ? (
            <View style={[styles.pos, { backgroundColor: C.surfaceAlt }]}>
              <Text style={[styles.posText, { color: C.textSub }]}>{w.part_of_speech}</Text>
            </View>
          ) : null}
        </View>

        {options.map((opt, k) => {
          const isRight = opt === w.definition;
          const isPicked = selected === opt;
          const state = !selected ? 'idle' : isRight ? 'right' : isPicked ? 'wrong' : 'dim';
          const border = state === 'right' ? GOOD : state === 'wrong' ? BAD : C.border;
          const bg = state === 'right' ? GOOD + (dark ? '26' : '14') : state === 'wrong' ? BAD + (dark ? '26' : '12') : C.surface;
          return (
            <Animated.View key={opt} style={state === 'wrong' ? { transform: [{ translateX: shake }] } : null}>
              <Pressable
                onPress={() => answer(opt)}
                disabled={!!selected}
                style={({ pressed }) => [
                  styles.opt,
                  { backgroundColor: bg, borderColor: border, opacity: state === 'dim' ? 0.5 : 1 },
                  pressed && styles.pressed,
                ]}
              >
                <View style={[styles.letter, {
                  backgroundColor: state === 'right' ? GOOD : state === 'wrong' ? BAD : C.surfaceAlt,
                }]}>
                  {state === 'right' ? <Check size={14} color="#fff" strokeWidth={3} />
                    : state === 'wrong' ? <X size={14} color="#fff" strokeWidth={3} />
                    : <Text style={[styles.letterText, { color: C.textSub }]}>{LETTERS[k]}</Text>}
                </View>
                <Text style={[styles.optText, { color: C.text }]}>{opt}</Text>
              </Pressable>
            </Animated.View>
          );
        })}
      </FadeIn>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  hidden: { display: 'none' },
  header: { paddingHorizontal: 16, paddingBottom: 12, gap: 12 },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  back: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 18, fontWeight: '800' },
  sub: { fontSize: 12, fontWeight: '600', marginTop: 1 },
  body: { flex: 1, paddingHorizontal: 18, paddingTop: 6 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.98 }] },
  shadow: { shadowColor: '#0F172A', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.06, shadowRadius: 14, elevation: 3 },

  learn: { paddingHorizontal: 18, paddingTop: 6, gap: 12 },
  learnTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  counter: { fontSize: 13, fontWeight: '600' },
  score: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  scoreText: { fontSize: 13, fontWeight: '800' },
  track: { height: 5, borderRadius: 3, overflow: 'hidden', marginBottom: 4 },
  fill: { height: 5, borderRadius: 3 },
  wordCard: { borderRadius: 22, borderWidth: 1, paddingVertical: 28, paddingHorizontal: 20, alignItems: 'center', gap: 10, marginBottom: 4 },
  ask: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8 },
  word: { fontSize: 30, fontWeight: '900', textAlign: 'center', letterSpacing: -0.4 },
  pos: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999 },
  posText: { fontSize: 12, fontWeight: '700', fontStyle: 'italic' },
  opt: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1.5, borderRadius: 16, padding: 14 },
  letter: { width: 28, height: 28, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  letterText: { fontSize: 13, fontWeight: '800' },
  optText: { flex: 1, fontSize: 14.5, lineHeight: 20, fontWeight: '500' },

  result: { paddingHorizontal: 18, paddingTop: 6, gap: 18 },
  resultCard: { alignItems: 'center', borderRadius: 22, borderWidth: 1, paddingVertical: 24, paddingHorizontal: 18, gap: 14 },
  verdict: { fontSize: 14, fontWeight: '700', textAlign: 'center' },
  resultBtns: { flexDirection: 'row', gap: 10, alignSelf: 'stretch' },
  primary: { flex: 1, height: 48, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  primaryText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  ghost: { flex: 1, height: 48, borderRadius: 14, borderWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  ghostText: { fontSize: 15, fontWeight: '800' },
  section: { fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.8 },
  missed: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 4 },
  missedWord: { fontSize: 15, fontWeight: '800' },
  missedDef: { fontSize: 13.5, lineHeight: 19 },
});

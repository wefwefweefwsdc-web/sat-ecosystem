import { useRevisionVisit } from '../../../../store/revision';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, Zap } from 'lucide-react-native';
import { mathVocabService } from '../../../../services/mathVocab';
import { useColors } from '../../../../lib/useColors';
import { useThemeStore } from '../../../../store/theme';
import { ScreenState } from '../../../../components/exam/ScreenState';
import { FlashDeck } from '../../../../components/vocab/FlashDeck';
import { MATH } from '../../../../components/vocab/MathUnitRow';

export default function MathVocabStudyScreen() {
  const { unitId } = useLocalSearchParams<{ unitId: string }>();
  // This tab screen stays mounted between visits. Keying on the unit starts every unit at its
  // first card, not at the last unit's index, which this unit may not have.
  return <UnitDeck key={unitId} unitId={unitId} />;
}

function UnitDeck({ unitId }: { unitId: string }) {
  const router = useRouter();
  const C = useColors();
  const dark = useThemeStore(s => s.isDark);
  const insets = useSafeAreaInsets();

  const { data: unit, isPending, error, refetch } = useQuery({
    queryKey: ['math-vocab-unit', unitId],
    queryFn: () => mathVocabService.getUnit(Number(unitId)),
  });

  // The unit itself does not say whether it is open; the list does (and is usually cached already).
  const { data: units } = useQuery({
    queryKey: ['math-vocab-units'],
    queryFn: () => mathVocabService.listUnits(),
  });
  const unlocked = units?.find(u => u.id === Number(unitId))?.is_unlocked ?? false;

  useRevisionVisit(unit?.title, `/(student)/math-vocab/${unitId}/study`, 'math');

  if (isPending) return <ScreenState C={C} loading />;
  if (!unit) {
    const detail = (error as any)?.response?.data?.detail;
    return (
      <ScreenState
        C={C}
        message={typeof detail === 'string' ? detail : 'This unit did not load. Check your connection and try again.'}
        onRetry={() => refetch()}
        onBack={() => router.back()}
      />
    );
  }
  if (unit.words.length === 0) {
    return <ScreenState C={C} message="This unit has no words yet." onBack={() => router.back()} />;
  }

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ flex: 1, backgroundColor: C.bg }}>
        <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
          <Pressable onPress={() => router.back()} hitSlop={10} style={[styles.back, { backgroundColor: C.surfaceAlt }]}>
            <ChevronLeft size={20} color={C.text} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={[styles.kicker, { color: MATH }]}>Math terms · cards</Text>
            <Text style={[styles.title, { color: C.text }]} numberOfLines={1}>{unit.title}</Text>
          </View>
          {unlocked ? (
            <Pressable
              onPress={() => router.push(`/(student)/math-vocab/${unitId}/quiz`)}
              style={({ pressed }) => [styles.quiz, { backgroundColor: MATH }, pressed && { opacity: 0.85 }]}
            >
              <Zap size={14} color="#fff" fill="#fff" />
              <Text style={styles.quizText}>Quiz</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={[styles.body, { paddingBottom: insets.bottom + 14 }]}>
          <FlashDeck words={unit.words} C={C} dark={dark} accent={MATH} />
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 12 },
  back: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  kicker: { fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.8 },
  title: { fontSize: 18, fontWeight: '800', marginTop: 1 },
  quiz: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, height: 34, borderRadius: 11 },
  quizText: { color: '#fff', fontSize: 13, fontWeight: '800' },
  body: { flex: 1, paddingHorizontal: 18, paddingTop: 6 },
});

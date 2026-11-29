import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { Lock, Trophy, Layers, Zap } from 'lucide-react-native';
import type { AppColors } from '../../lib/colors';
import type { MathVocabUnit } from '../../types/mathVocab';

export const MATH = '#7C3AED';
const PASS = '#10B981';

/** One math-terms unit: its number, best score as a bar, and Cards / Quiz. Locked until the one before is passed. */
export function MathUnitRow({ unit, index, C, dark }: {
  unit: MathVocabUnit; index: number; C: AppColors; dark: boolean;
}) {
  const router = useRouter();
  const locked = !unit.is_unlocked;
  const best = unit.best_score;
  const passed = best != null && best >= 70;
  const tone = passed ? PASS : MATH;

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: locked ? C.surfaceAlt : C.surface, borderColor: passed ? PASS + '55' : C.border },
        !dark && !locked && styles.shadow,
      ]}
    >
      <View style={styles.top}>
        <View style={[styles.badge, { backgroundColor: locked ? C.surface : tone + (dark ? '33' : '1A') }]}>
          {locked ? <Lock size={17} color={C.textMuted} />
            : passed ? <Trophy size={18} color={PASS} />
            : <Text style={[styles.badgeNum, { color: MATH }]}>{index + 1}</Text>}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: locked ? C.textMuted : C.text }]} numberOfLines={2}>{unit.title}</Text>
          <Text style={[styles.meta, { color: C.textSub }]}>
            {locked ? 'Pass the unit before with 70%' : `${unit.word_count} words${best != null ? ` · best ${Math.round(best)}%` : ''}`}
          </Text>
        </View>
      </View>

      {!locked ? (
        <>
          {best != null ? (
            <View style={[styles.track, { backgroundColor: C.surfaceAlt }]}>
              <View style={[styles.fill, { backgroundColor: tone, width: `${Math.min(100, Math.max(3, best))}%` }]} />
              <View style={[styles.mark, { backgroundColor: C.textMuted }]} />
            </View>
          ) : null}
          <View style={styles.actions}>
            <Pressable
              onPress={() => router.push(`/(student)/math-vocab/${unit.id}/study`)}
              style={({ pressed }) => [styles.btn, { borderColor: C.border, backgroundColor: C.surface }, pressed && styles.pressed]}
            >
              <Layers size={15} color={C.text} />
              <Text style={[styles.btnText, { color: C.text }]}>Cards</Text>
            </Pressable>
            <Pressable
              onPress={() => router.push(`/(student)/math-vocab/${unit.id}/quiz`)}
              style={({ pressed }) => [styles.btn, { backgroundColor: MATH, borderColor: MATH }, pressed && styles.pressed]}
            >
              <Zap size={15} color="#fff" fill="#fff" />
              <Text style={[styles.btnText, { color: '#fff' }]}>{passed ? 'Quiz again' : 'Take quiz'}</Text>
            </Pressable>
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, borderWidth: 1, padding: 14, gap: 12 },
  shadow: { shadowColor: '#0F172A', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.05, shadowRadius: 12, elevation: 2 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  badge: { width: 42, height: 42, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  badgeNum: { fontSize: 16, fontWeight: '900' },
  title: { fontSize: 15, fontWeight: '800' },
  meta: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 6, borderRadius: 3 },
  // Where 70% sits, so the bar shows how far off the pass is.
  mark: { position: 'absolute', left: '70%', top: 0, bottom: 0, width: 2, opacity: 0.5 },
  actions: { flexDirection: 'row', gap: 10 },
  btn: {
    flex: 1, height: 42, borderRadius: 12, borderWidth: 1,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7,
  },
  btnText: { fontSize: 14, fontWeight: '800' },
  pressed: { opacity: 0.85, transform: [{ scale: 0.98 }] },
});

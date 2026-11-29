import { useMemo, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Lightbulb } from 'lucide-react-native';
import { MathText } from '../MathText';
import { QuestionView, type QuestionLike } from './QuestionView';
import type { AppColors } from '../../lib/colors';

export interface ReviewItem {
  q: QuestionLike;
  number: number;
  correct: string[];
  user: string | null;
  /** null when the engine could not mark it (a question with no key). */
  isCorrect: boolean | null;
  explanation: string | null;
}

type Filter = 'all' | 'wrong' | 'right';

/** Every question once more, with the key and the pupil's own answer marked, and a filter. */
export function ReviewList({ items, C, dark }: { items: ReviewItem[]; C: AppColors; dark: boolean }) {
  const [filter, setFilter] = useState<Filter>(() => (items.some(i => i.isCorrect === false) ? 'wrong' : 'all'));
  const wrong = items.filter(i => i.isCorrect === false).length;
  const right = items.filter(i => i.isCorrect === true).length;
  const shown = useMemo(
    () => items.filter(i => (filter === 'all' ? true : filter === 'wrong' ? i.isCorrect === false : i.isCorrect === true)),
    [items, filter],
  );

  const chips: { key: Filter; label: string }[] = [
    { key: 'wrong', label: `Wrong · ${wrong}` },
    { key: 'right', label: `Correct · ${right}` },
    { key: 'all', label: `All · ${items.length}` },
  ];

  return (
    <View style={{ gap: 14 }}>
      <View style={styles.chips}>
        {chips.map(c => {
          const on = c.key === filter;
          return (
            <Pressable
              key={c.key}
              onPress={() => setFilter(c.key)}
              style={[styles.chip, { backgroundColor: on ? C.accent : C.surface, borderColor: on ? C.accent : C.border }]}
            >
              <Text style={[styles.chipText, { color: on ? '#fff' : C.textSub }]}>{c.label}</Text>
            </Pressable>
          );
        })}
      </View>

      {shown.length === 0 ? (
        <Text style={[styles.empty, { color: C.textSub }]}>
          {filter === 'wrong' ? 'Nothing wrong. Every answer was right.' : 'Nothing here.'}
        </Text>
      ) : null}

      {shown.map(item => {
        const tone = item.isCorrect === true ? '#10B981' : item.isCorrect === false ? '#EF4444' : C.textMuted;
        const label = item.isCorrect === true ? 'Correct' : item.isCorrect === false ? (item.user ? 'Wrong' : 'Not answered') : 'Not marked';
        return (
          <View key={item.q.id} style={[styles.card, { backgroundColor: C.surface, borderColor: C.border }]}>
            <View style={styles.cardHead}>
              <Text style={[styles.num, { color: C.textSub }]}>Question {item.number}</Text>
              <View style={[styles.badge, { backgroundColor: tone + '22' }]}>
                <Text style={[styles.badgeText, { color: tone }]}>{label}</Text>
              </View>
            </View>
            <QuestionView q={item.q} C={C} dark={dark} review={{ correct: item.correct, user: item.user }} />
            {item.explanation ? (
              <View style={[styles.explain, { backgroundColor: C.accentSoft }]}>
                <View style={styles.explainHead}>
                  <Lightbulb size={15} color={C.accent} />
                  <Text style={[styles.explainTitle, { color: C.accent }]}>Explanation</Text>
                </View>
                <MathText text={item.explanation} style={[styles.explainText, { color: C.text }]} fontSize={14} color={C.text} />
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  chipText: { fontSize: 13, fontWeight: '700' },
  empty: { textAlign: 'center', paddingVertical: 24, fontSize: 14, fontWeight: '600' },
  card: { borderRadius: 18, borderWidth: 1, padding: 16, gap: 12 },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  num: { fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.6 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  badgeText: { fontSize: 12, fontWeight: '800' },
  explain: { borderRadius: 14, padding: 12, gap: 6 },
  explainHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  explainTitle: { fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.5 },
  explainText: { fontSize: 14, lineHeight: 21 },
});

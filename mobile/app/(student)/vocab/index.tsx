import { useState } from 'react';
import { View, Text, FlatList, Pressable, StyleSheet, ActivityIndicator, RefreshControl } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { ChevronRight, BookOpen, Sigma } from 'lucide-react-native';
import { vocabularyService } from '../../../services/vocabulary';
import { mathVocabService } from '../../../services/mathVocab';
import { useColors } from '../../../lib/useColors';
import { useThemeStore } from '../../../store/theme';
import { Segmented } from '../../../components/vocab/Segmented';
import { FadeIn } from '../../../components/vocab/FadeIn';
import { MathUnitRow, MATH } from '../../../components/vocab/MathUnitRow';
import type { VocabularyBook } from '../../../types/vocabulary';
import type { AppColors } from '../../../lib/colors';

type Seg = 'english' | 'math';

export default function StudyScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const C = useColors();
  const dark = useThemeStore(s => s.isDark);
  const [seg, setSeg] = useState<Seg>('english');

  const books = useQuery({ queryKey: ['vocab-books'], queryFn: vocabularyService.getBooks });
  const units = useQuery({ queryKey: ['math-vocab-units'], queryFn: mathVocabService.listUnits });

  const active = seg === 'english' ? books : units;
  const passedUnits = (units.data ?? []).filter(u => u.best_score != null && u.best_score >= 70).length;
  const listPad = { paddingBottom: insets.bottom + 100 };
  const refresh = (
    <RefreshControl
      refreshing={active.isRefetching}
      onRefresh={() => { books.refetch(); units.refetch(); }}
      tintColor={C.accent}
    />
  );

  return (
    <View style={[styles.container, { paddingTop: insets.top, backgroundColor: C.bg }]}>
      <View style={styles.head}>
        <Text style={[styles.title, { color: C.text }]}>Words</Text>
        <Text style={[styles.subtitle, { color: C.textSub }]}>
          {seg === 'english' ? 'SAT words, one set at a time' : `Math terms · ${passedUnits} of ${units.data?.length ?? 0} units passed`}
        </Text>
      </View>
      <View style={styles.segWrap}>
        <Segmented<Seg>
          options={[{ value: 'english', label: 'English' }, { value: 'math', label: 'Math terms' }]}
          value={seg}
          onChange={setSeg}
          C={C}
          dark={dark}
        />
      </View>

      {active.isLoading ? (
        <View style={styles.center}><ActivityIndicator size="large" color={seg === 'math' ? MATH : C.accent} /></View>
      ) : active.isError && !active.data ? (
        <Empty
          C={C}
          title="Did not load"
          text="Check your connection and pull down to try again."
          action={{ label: 'Try again', onPress: () => active.refetch() }}
        />
      ) : seg === 'english' ? (
        <FlatList
          key="english"
          data={books.data ?? []}
          keyExtractor={b => String(b.id)}
          contentContainerStyle={[styles.list, listPad]}
          showsVerticalScrollIndicator={false}
          refreshControl={refresh}
          renderItem={({ item, index }) => (
            <FadeIn index={index}>
              <BookCard book={item} C={C} dark={dark} onPress={() => router.push(`/(student)/vocab/${item.id}`)} />
            </FadeIn>
          )}
          ListEmptyComponent={<Empty C={C} title="No word books yet" text="Your teacher has not added any yet." />}
        />
      ) : (
        <FlatList
          key="math"
          data={units.data ?? []}
          keyExtractor={u => String(u.id)}
          contentContainerStyle={[styles.list, listPad]}
          showsVerticalScrollIndicator={false}
          refreshControl={refresh}
          ListHeaderComponent={
            <View style={[styles.hint, { backgroundColor: MATH + (dark ? '26' : '12') }]}>
              <Sigma size={15} color={MATH} />
              <Text style={[styles.hintText, { color: C.text }]}>Score 70% on a quiz to open the next unit.</Text>
            </View>
          }
          renderItem={({ item, index }) => (
            <FadeIn index={index}>
              <MathUnitRow unit={item} index={index} C={C} dark={dark} />
            </FadeIn>
          )}
          ListEmptyComponent={<Empty C={C} title="No units yet" text="Math terms will appear here." />}
        />
      )}
    </View>
  );
}

function BookCard({ book, C, dark, onPress }: { book: VocabularyBook; C: AppColors; dark: boolean; onPress: () => void }) {
  const color = book.cover_color || C.accent;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.book,
        { backgroundColor: C.surface, borderColor: C.border },
        !dark && styles.shadow,
        pressed && styles.pressed,
      ]}
    >
      <View style={[styles.cover, { backgroundColor: color }]}>
        <View style={styles.spine} />
        <BookOpen size={22} color="#fff" />
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={[styles.bookTitle, { color: C.text }]} numberOfLines={2}>{book.title}</Text>
        {book.description ? (
          <Text style={[styles.bookDesc, { color: C.textSub }]} numberOfLines={2}>{book.description}</Text>
        ) : null}
        <View style={[styles.chip, { backgroundColor: color + (dark ? '33' : '1A') }]}>
          <Text style={[styles.chipText, { color: dark ? C.text : color }]}>
            {book.set_count} {book.set_count === 1 ? 'set' : 'sets'}
          </Text>
        </View>
      </View>
      <ChevronRight size={18} color={C.textMuted} />
    </Pressable>
  );
}

function Empty({ C, title, text, action }: {
  C: AppColors; title: string; text: string; action?: { label: string; onPress: () => void };
}) {
  return (
    <View style={styles.empty}>
      <View style={[styles.emptyIcon, { backgroundColor: C.surfaceAlt }]}>
        <BookOpen size={30} color={C.textMuted} strokeWidth={1.6} />
      </View>
      <Text style={[styles.emptyTitle, { color: C.text }]}>{title}</Text>
      <Text style={[styles.emptyText, { color: C.textSub }]}>{text}</Text>
      {action ? (
        <Pressable onPress={action.onPress} style={[styles.emptyBtn, { backgroundColor: C.accent }]}>
          <Text style={styles.emptyBtnText}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  head: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 14 },
  title: { fontSize: 30, fontWeight: '900', letterSpacing: -0.5 },
  subtitle: { fontSize: 14, fontWeight: '500', marginTop: 4 },
  segWrap: { paddingHorizontal: 20, paddingBottom: 14 },
  list: { paddingHorizontal: 20, paddingTop: 2, gap: 12 },
  shadow: { shadowColor: '#0F172A', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.05, shadowRadius: 12, elevation: 2 },
  pressed: { opacity: 0.9, transform: [{ scale: 0.985 }] },

  book: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 18, borderWidth: 1, padding: 12, paddingRight: 14 },
  cover: { width: 56, height: 72, borderRadius: 10, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  spine: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 7, backgroundColor: 'rgba(0,0,0,0.18)' },
  bookTitle: { fontSize: 16, fontWeight: '800' },
  bookDesc: { fontSize: 13, lineHeight: 18 },
  chip: { alignSelf: 'flex-start', paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999, marginTop: 2 },
  chipText: { fontSize: 11, fontWeight: '800' },

  hint: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 2 },
  hintText: { flex: 1, fontSize: 13, fontWeight: '600' },

  empty: { alignItems: 'center', paddingTop: 60, gap: 10, paddingHorizontal: 30 },
  emptyIcon: { width: 64, height: 64, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  emptyTitle: { fontSize: 17, fontWeight: '800' },
  emptyText: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  emptyBtn: { marginTop: 8, paddingHorizontal: 20, paddingVertical: 11, borderRadius: 12 },
  emptyBtnText: { color: '#fff', fontSize: 14, fontWeight: '800' },
});

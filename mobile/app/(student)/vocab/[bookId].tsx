import { View, Text, FlatList, Pressable, StyleSheet } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, BookOpen } from 'lucide-react-native';
import { vocabularyService } from '../../../services/vocabulary';
import { useColors } from '../../../lib/useColors';
import { useThemeStore } from '../../../store/theme';
import { ScreenState } from '../../../components/exam/ScreenState';
import { FadeIn } from '../../../components/vocab/FadeIn';

export default function BookScreen() {
  const { bookId } = useLocalSearchParams<{ bookId: string }>();
  const router = useRouter();
  const C = useColors();
  const dark = useThemeStore(s => s.isDark);
  const insets = useSafeAreaInsets();

  const { data: book, isPending, error, refetch } = useQuery({
    queryKey: ['vocab-book', bookId],
    queryFn: () => vocabularyService.getBook(Number(bookId)),
  });

  if (isPending) return <ScreenState C={C} loading />;
  if (!book) {
    const detail = (error as any)?.response?.data?.detail;
    return (
      <ScreenState
        C={C}
        message={typeof detail === 'string' ? detail : 'This book did not load. Check your connection and try again.'}
        onRetry={() => refetch()}
        onBack={() => router.back()}
      />
    );
  }

  const color = book.cover_color || C.accent;
  const words = book.sets.reduce((n, s) => n + (s.word_count ?? 0), 0);

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ flex: 1, backgroundColor: C.bg }}>
        <View style={[styles.hero, { backgroundColor: color, paddingTop: insets.top + 10 }]}>
          <View style={styles.heroGlow} />
          <Pressable onPress={() => router.back()} hitSlop={10} style={styles.back}>
            <ChevronLeft size={20} color="#fff" />
          </Pressable>
          <View style={styles.heroRow}>
            <View style={styles.heroIcon}><BookOpen size={22} color="#fff" /></View>
            <View style={{ flex: 1 }}>
              <Text style={styles.title} numberOfLines={3}>{book.title}</Text>
              <Text style={styles.heroSub}>
                {book.sets.length} {book.sets.length === 1 ? 'set' : 'sets'}{words ? ` · ${words} words` : ''}
              </Text>
            </View>
          </View>
          {book.description ? <Text style={styles.desc} numberOfLines={3}>{book.description}</Text> : null}
        </View>

        <FlatList
          data={book.sets}
          keyExtractor={s => String(s.id)}
          contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 100 }]}
          showsVerticalScrollIndicator={false}
          renderItem={({ item, index }) => (
            <FadeIn index={index}>
              <Pressable
                onPress={() => router.push(`/(student)/vocab/study/${item.id}`)}
                style={({ pressed }) => [
                  styles.row,
                  { backgroundColor: C.surface, borderColor: C.border },
                  !dark && styles.shadow,
                  pressed && styles.pressed,
                ]}
              >
                <View style={[styles.num, { backgroundColor: color + (dark ? '33' : '1A') }]}>
                  <Text style={[styles.numText, { color: dark ? C.text : color }]}>{index + 1}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.rowTitle, { color: C.text }]} numberOfLines={2}>{item.title}</Text>
                  <Text style={[styles.rowMeta, { color: C.textSub }]}>{item.word_count} words · cards and a quick test</Text>
                </View>
                <ChevronRight size={18} color={C.textMuted} />
              </Pressable>
            </FadeIn>
          )}
          ListEmptyComponent={
            <Text style={[styles.empty, { color: C.textSub }]}>No sets in this book yet.</Text>
          }
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  hero: { paddingHorizontal: 18, paddingBottom: 20, gap: 14, overflow: 'hidden', borderBottomLeftRadius: 24, borderBottomRightRadius: 24 },
  heroGlow: {
    position: 'absolute', right: -60, top: -40, width: 200, height: 200, borderRadius: 100,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  back: {
    width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  heroIcon: {
    width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  title: { fontSize: 22, fontWeight: '900', color: '#fff', letterSpacing: -0.3 },
  heroSub: { fontSize: 13, fontWeight: '600', color: 'rgba(255,255,255,0.85)', marginTop: 3 },
  desc: { fontSize: 13, lineHeight: 19, color: 'rgba(255,255,255,0.85)' },
  list: { padding: 16, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, borderWidth: 1, padding: 14 },
  shadow: { shadowColor: '#0F172A', shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.04, shadowRadius: 8, elevation: 1 },
  pressed: { opacity: 0.9, transform: [{ scale: 0.985 }] },
  num: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  numText: { fontSize: 14, fontWeight: '900' },
  rowTitle: { fontSize: 15, fontWeight: '800' },
  rowMeta: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  empty: { textAlign: 'center', fontSize: 14, paddingVertical: 32 },
});

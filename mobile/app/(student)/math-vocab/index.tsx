import { View, Text, FlatList, Pressable, StyleSheet, ActivityIndicator, RefreshControl } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { ChevronLeft, Sigma } from 'lucide-react-native';
import { mathVocabService } from '../../../services/mathVocab';
import { useColors } from '../../../lib/useColors';
import { useThemeStore } from '../../../store/theme';
import { FadeIn } from '../../../components/vocab/FadeIn';
import { MathUnitRow, MATH } from '../../../components/vocab/MathUnitRow';

export default function MathVocabScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const C = useColors();
  const dark = useThemeStore(s => s.isDark);
  const { data: units = [], isLoading, isRefetching, refetch } = useQuery({
    queryKey: ['math-vocab-units'],
    queryFn: mathVocabService.listUnits,
  });
  const passed = units.filter(u => u.best_score != null && u.best_score >= 70).length;

  return (
    <View style={[styles.container, { paddingTop: insets.top, backgroundColor: C.bg }]}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={[styles.back, { backgroundColor: C.surfaceAlt }]}>
          <ChevronLeft size={20} color={C.text} />
        </Pressable>
        <View style={[styles.icon, { backgroundColor: MATH + (dark ? '33' : '1A') }]}>
          <Sigma size={20} color={MATH} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: C.text }]}>Math terms</Text>
          <Text style={[styles.sub, { color: C.textSub }]}>
            {units.length ? `${passed} of ${units.length} units passed · 70% opens the next` : 'Score 70% to open the next unit'}
          </Text>
        </View>
      </View>

      {isLoading ? (
        <View style={styles.center}><ActivityIndicator size="large" color={MATH} /></View>
      ) : (
        <FlatList
          data={units}
          keyExtractor={u => String(u.id)}
          contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 100 }]}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={MATH} />}
          renderItem={({ item, index }) => (
            <FadeIn index={index}>
              <MathUnitRow unit={item} index={index} C={C} dark={dark} />
            </FadeIn>
          )}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={[styles.emptyTitle, { color: C.text }]}>No units yet</Text>
              <Text style={[styles.emptyText, { color: C.textSub }]}>Math terms will appear here.</Text>
            </View>
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 14 },
  back: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  icon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 20, fontWeight: '900' },
  sub: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  list: { paddingHorizontal: 16, paddingTop: 4, gap: 12 },
  empty: { alignItems: 'center', paddingTop: 60, gap: 6 },
  emptyTitle: { fontSize: 17, fontWeight: '800' },
  emptyText: { fontSize: 14 },
});

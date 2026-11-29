import { View, Text, ScrollView, TouchableOpacity, StyleSheet, ActivityIndicator, RefreshControl } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { coursesApi } from '../../../../services/courses';

const STATUS_COLOR: Record<string, string> = {
  active: '#10b981',
  slow: '#f59e0b',
  inactive: '#ef4444',
};

export default function CourseProgressScreen() {
  const { courseId } = useLocalSearchParams<{ courseId: string }>();
  const router = useRouter();

  const { data: students = [], isLoading, refetch } = useQuery({
    queryKey: ['course-progress', courseId],
    queryFn: () => coursesApi.getCourseProgress(Number(courseId)),
    refetchInterval: 30_000,
  });

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.container}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.back()}><ChevronLeft size={24} color="#111827" /></TouchableOpacity>
          <Text style={styles.title}>Student Progress</Text>
          <Text style={styles.count}>{students.length} enrolled</Text>
        </View>

        {isLoading ? (
          <View style={styles.center}><ActivityIndicator size="large" color="#4F46E5" /></View>
        ) : (
          <ScrollView
            contentContainerStyle={styles.list}
            refreshControl={<RefreshControl refreshing={isLoading} onRefresh={refetch} />}
          >
            {students.map(s => {
              const pct = s.total_lessons > 0 ? (s.total_lessons_completed / s.total_lessons) * 100 : 0;
              return (
                <View key={s.user_id} style={styles.card}>
                  <View style={styles.cardTop}>
                    <View style={styles.nameWrap}>
                      <Text style={styles.studentName}>{s.full_name}</Text>
                      <Text style={styles.studentEmail}>{s.email}</Text>
                    </View>
                    <View style={[styles.statusBadge, { backgroundColor: STATUS_COLOR[s.status] + '22' }]}>
                      <Text style={[styles.statusText, { color: STATUS_COLOR[s.status] }]}>{s.status}</Text>
                    </View>
                  </View>
                  <View style={styles.progressWrap}>
                    <View style={styles.progressBar}>
                      <View style={[styles.progressFill, { width: `${pct}%` }]} />
                    </View>
                    <Text style={styles.progressLabel}>{s.total_lessons_completed}/{s.total_lessons} lessons</Text>
                  </View>
                  {s.current_topic_title && (
                    <Text style={styles.currentTopic}>📍 {s.current_topic_title}</Text>
                  )}
                </View>
              );
            })}
            {students.length === 0 && <Text style={styles.empty}>No enrolled students yet.</Text>}
          </ScrollView>
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f9fafb' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { backgroundColor: '#fff', padding: 16, paddingTop: 52, borderBottomWidth: 1, borderBottomColor: '#f3f4f6', flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { flex: 1, fontSize: 18, fontWeight: '700', color: '#111827' },
  count: { fontSize: 13, color: '#6b7280' },
  list: { padding: 12, gap: 10 },
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 14, gap: 10, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 3, elevation: 2 },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  nameWrap: { flex: 1 },
  studentName: { fontSize: 15, fontWeight: '700', color: '#111827' },
  studentEmail: { fontSize: 12, color: '#6b7280', marginTop: 1 },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20 },
  statusText: { fontSize: 11, fontWeight: '700' },
  progressWrap: { gap: 4 },
  progressBar: { height: 6, backgroundColor: '#e5e7eb', borderRadius: 3 },
  progressFill: { height: 6, backgroundColor: '#4F46E5', borderRadius: 3 },
  progressLabel: { fontSize: 12, color: '#6b7280' },
  currentTopic: { fontSize: 12, color: '#6b7280' },
  empty: { textAlign: 'center', color: '#9ca3af', marginTop: 40 },
});

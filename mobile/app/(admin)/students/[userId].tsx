import { useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, ActivityIndicator, Alert } from 'react-native';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { ChevronLeft, Plus, X } from 'lucide-react-native';
import { usersService } from '../../../services/auth';
import { coursesApi } from '../../../services/courses';

export default function StudentDetailScreen() {
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [showEnrollPicker, setShowEnrollPicker] = useState(false);

  const { data: user } = useQuery({
    queryKey: ['user', userId],
    queryFn: () => usersService.getUser(Number(userId)),
  });

  const { data: allCourses = [] } = useQuery({
    queryKey: ['courses-all'],
    queryFn: coursesApi.listMyCourses,
  });

  // For each course, check if user is enrolled
  const enrollmentQueries = useQuery({
    queryKey: ['enrollments-all', userId],
    queryFn: async () => {
      const results: Record<number, boolean> = {};
      await Promise.all(
        allCourses.map(async (c) => {
          try {
            const enrollments = await coursesApi.listEnrollments(c.id);
            results[c.id] = enrollments.some(e => e.user_id === Number(userId));
          } catch {
            results[c.id] = false;
          }
        })
      );
      return results;
    },
    enabled: allCourses.length > 0,
  });

  const enrolledMap = enrollmentQueries.data ?? {};
  const enrolledCourses = allCourses.filter(c => enrolledMap[c.id]);
  const unenrolledCourses = allCourses.filter(c => !enrolledMap[c.id]);

  const enrollMutation = useMutation({
    mutationFn: (courseId: number) => coursesApi.enrollStudent(courseId, Number(userId)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['enrollments-all', userId] });
      setShowEnrollPicker(false);
    },
    onError: () => Alert.alert('Error', 'Failed to enroll student'),
  });

  const unenrollMutation = useMutation({
    mutationFn: (courseId: number) => coursesApi.unenrollStudent(courseId, Number(userId)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['enrollments-all', userId] });
    },
    onError: () => Alert.alert('Error', 'Failed to unenroll student'),
  });

  if (!user) return <View style={styles.center}><ActivityIndicator size="large" color="#4F46E5" /></View>;

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.container}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.back()}><ChevronLeft size={24} color="#111827" /></TouchableOpacity>
          <Text style={styles.headerTitle}>Student Detail</Text>
        </View>
        <ScrollView contentContainerStyle={styles.content}>
          {/* User info */}
          <View style={styles.card}>
            <Text style={styles.name}>{user.full_name ?? '(no name)'}</Text>
            <Text style={styles.meta}>{user.email}</Text>
            {user.phone && <Text style={styles.meta}>{user.phone}</Text>}
          </View>

          {/* Enrolled courses */}
          <Text style={styles.sectionTitle}>Enrolled Courses</Text>
          {enrolledCourses.length === 0 ? (
            <Text style={styles.empty}>Not enrolled in any courses.</Text>
          ) : (
            enrolledCourses.map(course => (
              <View key={course.id} style={styles.courseRow}>
                <View style={[styles.colorDot, { backgroundColor: course.cover_color }]} />
                <Text style={styles.courseName}>{course.title}</Text>
                <TouchableOpacity
                  style={styles.unenrollBtn}
                  onPress={() => Alert.alert('Unenroll', `Remove from "${course.title}"?`, [
                    { text: 'Cancel', style: 'cancel' },
                    { text: 'Unenroll', style: 'destructive', onPress: () => unenrollMutation.mutate(course.id) },
                  ])}
                >
                  <X size={16} color="#ef4444" />
                </TouchableOpacity>
              </View>
            ))
          )}

          {/* Enroll in course */}
          {unenrolledCourses.length > 0 && (
            <>
              <TouchableOpacity style={styles.enrollBtn} onPress={() => setShowEnrollPicker(s => !s)}>
                <Plus size={16} color="#4F46E5" />
                <Text style={styles.enrollBtnText}>Enroll in Course</Text>
              </TouchableOpacity>
              {showEnrollPicker && (
                <View style={styles.picker}>
                  {unenrolledCourses.map(c => (
                    <TouchableOpacity
                      key={c.id}
                      style={styles.pickerRow}
                      onPress={() => enrollMutation.mutate(c.id)}
                    >
                      <View style={[styles.colorDot, { backgroundColor: c.cover_color }]} />
                      <Text style={styles.pickerName}>{c.title}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </>
          )}
        </ScrollView>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f9fafb' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, paddingTop: 52, backgroundColor: '#fff', borderBottomWidth: 1, borderBottomColor: '#f3f4f6' },
  headerTitle: { fontSize: 18, fontWeight: '700', color: '#111827' },
  content: { padding: 16, gap: 12 },
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 16, gap: 4, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 3, elevation: 2 },
  name: { fontSize: 18, fontWeight: '800', color: '#111827' },
  meta: { fontSize: 14, color: '#6b7280' },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: '#111827', marginTop: 8 },
  empty: { color: '#9ca3af', fontSize: 14, marginTop: 4 },
  courseRow: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#fff', borderRadius: 10, padding: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.04, shadowRadius: 2, elevation: 1 },
  colorDot: { width: 12, height: 12, borderRadius: 6 },
  courseName: { flex: 1, fontSize: 14, fontWeight: '600', color: '#111827' },
  unenrollBtn: { padding: 4 },
  enrollBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: '#4F46E5', borderRadius: 10, padding: 12, marginTop: 4 },
  enrollBtnText: { fontSize: 14, fontWeight: '600', color: '#4F46E5' },
  picker: { backgroundColor: '#fff', borderRadius: 10, overflow: 'hidden', borderWidth: 1, borderColor: '#e5e7eb' },
  pickerRow: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderBottomWidth: 1, borderBottomColor: '#f3f4f6' },
  pickerName: { fontSize: 14, color: '#111827' },
});

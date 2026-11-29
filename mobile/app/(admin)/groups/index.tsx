import { useState } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet,
  ActivityIndicator, TextInput, RefreshControl, Alert,
} from 'react-native';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Search, Users, ChevronRight } from 'lucide-react-native';
import { adminGroupsService, AdminGroupOut } from '../../../services/adminGroups';

export default function AdminGroupsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState('');

  const { data: groups = [], isLoading, refetch } = useQuery({
    queryKey: ['admin-groups'],
    queryFn: adminGroupsService.listAllGroups,
    staleTime: 30_000,
  });

  const filtered = search
    ? groups.filter(g =>
        g.name.toLowerCase().includes(search.toLowerCase()) ||
        g.teacher_name?.toLowerCase().includes(search.toLowerCase()) ||
        g.teacher_email?.toLowerCase().includes(search.toLowerCase())
      )
    : groups;

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Text style={styles.title}>Teacher Groups</Text>
        <Text style={styles.subtitle}>{filtered.length} group{filtered.length !== 1 ? 's' : ''}</Text>
      </View>

      <View style={styles.searchWrap}>
        <Search size={16} color="#9ca3af" />
        <TextInput
          style={styles.searchInput}
          value={search}
          onChangeText={setSearch}
          placeholder="Search by group or teacher..."
          autoCapitalize="none"
        />
      </View>

      {isLoading ? (
        <View style={styles.center}><ActivityIndicator size="large" color="#4F46E5" /></View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={g => String(g.id)}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={isLoading} onRefresh={refetch} />}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Users size={40} color="#d1d5db" />
              <Text style={styles.emptyText}>No groups found</Text>
            </View>
          }
          renderItem={({ item }) => (
            <TouchableOpacity
              style={styles.groupRow}
              onPress={() => router.push(`/(admin)/groups/${item.id}`)}
              activeOpacity={0.7}
            >
              <View style={styles.groupIcon}>
                <Text style={styles.groupIconText}>{item.name.charAt(0).toUpperCase()}</Text>
              </View>
              <View style={styles.groupInfo}>
                <Text style={styles.groupName}>{item.name}</Text>
                <Text style={styles.groupTeacher} numberOfLines={1}>
                  {item.teacher_name || item.teacher_email || `Teacher #${item.teacher_id}`}
                </Text>
                {item.course_title && (
                  <Text style={styles.groupCourse} numberOfLines={1}>{item.course_title}</Text>
                )}
              </View>
              <View style={styles.groupRight}>
                <View style={styles.studentBadge}>
                  <Users size={12} color="#4F46E5" />
                  <Text style={styles.studentCount}>{item.student_count}</Text>
                </View>
                <View style={[styles.statusDot, { backgroundColor: item.is_active ? '#10b981' : '#d1d5db' }]} />
                <ChevronRight size={16} color="#9ca3af" />
              </View>
            </TouchableOpacity>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  header: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8 },
  title: { fontSize: 26, fontWeight: '800', color: '#111827' },
  subtitle: { fontSize: 13, color: '#6b7280', marginTop: 2 },

  searchWrap: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: '#f3f4f6', borderRadius: 12,
    paddingHorizontal: 12, paddingVertical: 9,
    marginHorizontal: 20, marginBottom: 12,
  },
  searchInput: { flex: 1, fontSize: 14, color: '#111827' },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },

  list: { paddingHorizontal: 20, paddingBottom: 40, gap: 10 },

  groupRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: '#f9fafb', borderRadius: 14, padding: 14,
    borderWidth: 1, borderColor: '#e5e7eb',
  },
  groupIcon: {
    width: 42, height: 42, borderRadius: 12,
    backgroundColor: '#ede9fe', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  groupIconText: { fontSize: 18, fontWeight: '800', color: '#7c3aed' },
  groupInfo: { flex: 1, gap: 2 },
  groupName: { fontSize: 15, fontWeight: '700', color: '#111827' },
  groupTeacher: { fontSize: 12, color: '#6b7280' },
  groupCourse: { fontSize: 11, color: '#9ca3af' },
  groupRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  studentBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    backgroundColor: '#ede9fe', borderRadius: 8, paddingHorizontal: 6, paddingVertical: 3,
  },
  studentCount: { fontSize: 12, fontWeight: '700', color: '#4F46E5' },
  statusDot: { width: 8, height: 8, borderRadius: 4 },

  empty: { alignItems: 'center', paddingVertical: 60, gap: 12 },
  emptyText: { fontSize: 15, color: '#9ca3af' },
});

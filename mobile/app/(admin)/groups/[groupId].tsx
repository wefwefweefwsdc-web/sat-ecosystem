import { useState } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet,
  ActivityIndicator, TextInput, Alert, ScrollView,
} from 'react-native';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, UserPlus, UserMinus, Search, Users } from 'lucide-react-native';
import { adminGroupsService, GroupStudent } from '../../../services/adminGroups';

export default function AdminGroupDetailScreen() {
  const { groupId } = useLocalSearchParams<{ groupId: string }>();
  const id = Number(groupId);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();

  const [addMode, setAddMode] = useState(false);
  const [search, setSearch] = useState('');

  const { data: members = [], isLoading: loadingMembers } = useQuery({
    queryKey: ['admin-group-students', id],
    queryFn: () => adminGroupsService.getGroupStudents(id),
  });

  const { data: allStudents = [], isLoading: loadingAll } = useQuery({
    queryKey: ['admin-all-students'],
    queryFn: adminGroupsService.listAllStudents,
    enabled: addMode,
  });

  const { data: groups = [] } = useQuery({
    queryKey: ['admin-groups'],
    queryFn: adminGroupsService.listAllGroups,
  });

  const group = groups.find(g => g.id === id);

  const addMutation = useMutation({
    mutationFn: (userId: number) => adminGroupsService.addStudent(id, userId),
    onSuccess: (s: GroupStudent) => {
      qc.invalidateQueries({ queryKey: ['admin-group-students', id] });
      qc.invalidateQueries({ queryKey: ['admin-groups'] });
      Alert.alert('Added', `${s.full_name || s.email} added to the group`);
    },
    onError: (e: any) => Alert.alert('Error', e.response?.data?.detail || 'Could not add student'),
  });

  const removeMutation = useMutation({
    mutationFn: (studentId: number) => adminGroupsService.removeStudent(id, studentId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-group-students', id] });
      qc.invalidateQueries({ queryKey: ['admin-groups'] });
    },
    onError: (e: any) => Alert.alert('Error', e.response?.data?.detail || 'Could not remove student'),
  });

  const memberIds = new Set(members.map(m => m.id));
  const filteredForAdd = allStudents.filter(s =>
    !memberIds.has(s.id) &&
    (s.full_name?.toLowerCase().includes(search.toLowerCase()) ||
      s.email.toLowerCase().includes(search.toLowerCase()))
  );

  const confirmRemove = (student: GroupStudent) => {
    Alert.alert(
      'Remove Student',
      `Remove ${student.full_name || student.email} from this group?`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Remove', style: 'destructive', onPress: () => removeMutation.mutate(student.id) },
      ]
    );
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <ArrowLeft size={22} color="#111827" />
        </TouchableOpacity>
        <View style={styles.headerInfo}>
          <Text style={styles.title} numberOfLines={1}>{group?.name ?? `Group #${id}`}</Text>
          {group?.teacher_name && <Text style={styles.subtitle}>{group.teacher_name}</Text>}
        </View>
        <TouchableOpacity
          style={[styles.addBtn, addMode && styles.addBtnActive]}
          onPress={() => { setAddMode(a => !a); setSearch(''); }}
        >
          <UserPlus size={18} color={addMode ? '#fff' : '#4F46E5'} />
        </TouchableOpacity>
      </View>

      {/* Add student panel */}
      {addMode && (
        <View style={styles.addPanel}>
          <View style={styles.searchWrap}>
            <Search size={14} color="#9ca3af" />
            <TextInput
              autoFocus
              style={styles.searchInput}
              value={search}
              onChangeText={setSearch}
              placeholder="Search students..."
              autoCapitalize="none"
            />
          </View>
          {loadingAll ? (
            <ActivityIndicator color="#4F46E5" style={{ marginVertical: 12 }} />
          ) : (
            <FlatList
              data={filteredForAdd}
              keyExtractor={s => String(s.id)}
              style={styles.addList}
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={
                <Text style={styles.noResults}>{search ? 'No matching students' : 'All students are already enrolled'}</Text>
              }
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={styles.addRow}
                  onPress={() => addMutation.mutate(item.id)}
                  disabled={addMutation.isPending}
                >
                  <View style={styles.avatar}>
                    <Text style={styles.avatarText}>{(item.full_name || item.email).charAt(0).toUpperCase()}</Text>
                  </View>
                  <View style={styles.userInfo}>
                    <Text style={styles.userName}>{item.full_name || '—'}</Text>
                    <Text style={styles.userEmail}>{item.email}</Text>
                  </View>
                  <UserPlus size={16} color="#4F46E5" />
                </TouchableOpacity>
              )}
            />
          )}
        </View>
      )}

      {/* Members list */}
      <View style={styles.membersHeader}>
        <Users size={15} color="#6b7280" />
        <Text style={styles.membersTitle}>{members.filter(m => m.is_active).length} enrolled students</Text>
      </View>

      {loadingMembers ? (
        <View style={styles.center}><ActivityIndicator size="large" color="#4F46E5" /></View>
      ) : (
        <FlatList
          data={members.filter(m => m.is_active)}
          keyExtractor={m => String(m.id)}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Users size={36} color="#d1d5db" />
              <Text style={styles.emptyText}>No students enrolled yet</Text>
            </View>
          }
          renderItem={({ item }) => (
            <View style={styles.memberRow}>
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>{(item.full_name || item.email).charAt(0).toUpperCase()}</Text>
              </View>
              <View style={styles.userInfo}>
                <Text style={styles.userName}>{item.full_name || '—'}</Text>
                <Text style={styles.userEmail}>{item.email}</Text>
              </View>
              <TouchableOpacity
                style={styles.removeBtn}
                onPress={() => confirmRemove(item)}
                disabled={removeMutation.isPending}
              >
                <UserMinus size={16} color="#ef4444" />
              </TouchableOpacity>
            </View>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },

  header: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#f3f4f6',
  },
  backBtn: { padding: 4 },
  headerInfo: { flex: 1 },
  title: { fontSize: 18, fontWeight: '800', color: '#111827' },
  subtitle: { fontSize: 12, color: '#6b7280', marginTop: 1 },
  addBtn: {
    width: 36, height: 36, borderRadius: 10, backgroundColor: '#ede9fe',
    alignItems: 'center', justifyContent: 'center',
  },
  addBtnActive: { backgroundColor: '#4F46E5' },

  addPanel: {
    borderBottomWidth: 1, borderBottomColor: '#e5e7eb',
    backgroundColor: '#f9fafb', maxHeight: 280,
  },
  searchWrap: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: '#fff', borderRadius: 10, borderWidth: 1, borderColor: '#e5e7eb',
    paddingHorizontal: 10, paddingVertical: 8,
    margin: 12,
  },
  searchInput: { flex: 1, fontSize: 14, color: '#111827' },
  addList: { maxHeight: 200 },
  addRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: 1, borderTopColor: '#f3f4f6',
  },
  noResults: { fontSize: 13, color: '#9ca3af', textAlign: 'center', paddingVertical: 16 },

  membersHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 20, paddingVertical: 10,
  },
  membersTitle: { fontSize: 13, fontWeight: '600', color: '#6b7280' },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { paddingHorizontal: 16, paddingBottom: 40, gap: 8 },

  memberRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: '#f9fafb', borderRadius: 12, padding: 12,
    borderWidth: 1, borderColor: '#e5e7eb',
  },
  avatar: {
    width: 38, height: 38, borderRadius: 10,
    backgroundColor: '#ede9fe', alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { fontSize: 15, fontWeight: '800', color: '#7c3aed' },
  userInfo: { flex: 1 },
  userName: { fontSize: 14, fontWeight: '600', color: '#111827' },
  userEmail: { fontSize: 12, color: '#6b7280', marginTop: 1 },
  removeBtn: { padding: 6 },

  empty: { alignItems: 'center', paddingVertical: 40, gap: 10 },
  emptyText: { fontSize: 14, color: '#9ca3af' },
});

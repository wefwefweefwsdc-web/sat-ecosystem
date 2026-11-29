import { useState } from 'react';
import { View, Text, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator, TextInput, RefreshControl } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Search } from 'lucide-react-native';
import { usersService } from '../../../services/auth';
import type { User } from '../../../types/auth';

export default function StudentsScreen() {
  const router = useRouter();
  const [search, setSearch] = useState('');

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['users', search],
    queryFn: () => usersService.list({ search: search || undefined }),
    staleTime: 30_000,
  });

  // GET /users is paginated — { items, total, page, page_size, total_pages } — whatever the
  // service's return type says; a bare array is tolerated too.
  const page = data as unknown as { items?: User[]; total?: number } | User[] | undefined;
  const users = Array.isArray(page) ? page : page?.items ?? [];
  const total = Array.isArray(page) ? page.length : page?.total ?? users.length;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Students</Text>
        <Text style={styles.subtitle}>{total} total users</Text>
      </View>
      <View style={styles.searchWrap}>
        <Search size={16} color="#9ca3af" style={styles.searchIcon} />
        <TextInput
          style={styles.searchInput}
          value={search}
          onChangeText={setSearch}
          placeholder="Search by name, email, phone..."
          autoCapitalize="none"
        />
      </View>
      {isLoading ? (
        <View style={styles.center}><ActivityIndicator size="large" color="#4F46E5" /></View>
      ) : (
        <FlatList
          data={users}
          keyExtractor={u => String(u.id)}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={isLoading} onRefresh={refetch} />}
          renderItem={({ item }) => (
            <TouchableOpacity style={styles.userRow} onPress={() => router.push(`/(admin)/students/${item.id}`)}>
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>{(item.full_name || item.email).charAt(0).toUpperCase()}</Text>
              </View>
              <View style={styles.userInfo}>
                <Text style={styles.userName}>{item.full_name || '(no name)'}</Text>
                <Text style={styles.userEmail}>{item.email}</Text>
                {item.phone && <Text style={styles.userPhone}>{item.phone}</Text>}
              </View>
              <View style={[styles.rolePill, item.role === 'admin' ? styles.adminPill : styles.studentPill]}>
                <Text style={styles.rolePillText}>{item.role}</Text>
              </View>
            </TouchableOpacity>
          )}
          ListEmptyComponent={<Text style={styles.empty}>No users found.</Text>}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f9fafb' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { backgroundColor: '#fff', padding: 20, paddingTop: 56, borderBottomWidth: 1, borderBottomColor: '#f3f4f6' },
  title: { fontSize: 24, fontWeight: '800', color: '#111827' },
  subtitle: { fontSize: 13, color: '#6b7280', marginTop: 2 },
  searchWrap: { flexDirection: 'row', alignItems: 'center', margin: 12, backgroundColor: '#fff', borderRadius: 10, borderWidth: 1, borderColor: '#e5e7eb', paddingHorizontal: 12 },
  searchIcon: { marginRight: 8 },
  searchInput: { flex: 1, paddingVertical: 12, fontSize: 14, color: '#111827' },
  list: { paddingHorizontal: 12, paddingBottom: 16, gap: 8 },
  userRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#fff',
    borderRadius: 10, padding: 14, shadowColor: '#000', shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05, shadowRadius: 3, elevation: 1,
  },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#eff0ff', alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 16, fontWeight: '700', color: '#4F46E5' },
  userInfo: { flex: 1 },
  userName: { fontSize: 15, fontWeight: '700', color: '#111827' },
  userEmail: { fontSize: 12, color: '#6b7280' },
  userPhone: { fontSize: 12, color: '#6b7280' },
  rolePill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20 },
  studentPill: { backgroundColor: '#f3f4f6' },
  adminPill: { backgroundColor: '#fef3c7' },
  rolePillText: { fontSize: 11, fontWeight: '700', color: '#374151' },
  empty: { textAlign: 'center', color: '#9ca3af', marginTop: 40 },
});

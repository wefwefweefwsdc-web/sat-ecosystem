import { View, Text, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { LogOut, Shield } from 'lucide-react-native';
import { useAuthStore } from '../../store/auth';
import { authService } from '../../services/auth';

export default function AdminProfileScreen() {
  const { user, logout } = useAuthStore();
  const router = useRouter();

  const handleLogout = async () => {
    Alert.alert('Sign Out', 'Are you sure?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign Out', style: 'destructive', onPress: async () => {
          try { await authService.logout(); } catch {}
          await logout();
          router.replace('/(auth)/login');
        }
      }
    ]);
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}><Text style={styles.title}>Profile</Text></View>
      <View style={styles.card}>
        <View style={styles.avatar}><Shield size={32} color="#4F46E5" /></View>
        <Text style={styles.name}>{user?.full_name ?? 'Admin'}</Text>
        <Text style={styles.email}>{user?.email}</Text>
        <View style={styles.adminBadge}><Text style={styles.adminBadgeText}>ADMIN</Text></View>
      </View>
      <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout}>
        <LogOut size={18} color="#ef4444" />
        <Text style={styles.logoutText}>Sign Out</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f9fafb' },
  header: { backgroundColor: '#fff', padding: 20, paddingTop: 56, borderBottomWidth: 1, borderBottomColor: '#f3f4f6' },
  title: { fontSize: 24, fontWeight: '800', color: '#111827' },
  card: { margin: 16, backgroundColor: '#fff', borderRadius: 16, padding: 24, alignItems: 'center', gap: 6, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 4, elevation: 2 },
  avatar: { width: 72, height: 72, borderRadius: 36, backgroundColor: '#fef3c7', alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  name: { fontSize: 20, fontWeight: '800', color: '#111827' },
  email: { fontSize: 14, color: '#6b7280' },
  adminBadge: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: 20, backgroundColor: '#fef3c7', marginTop: 8 },
  adminBadgeText: { fontSize: 12, fontWeight: '700', color: '#92400e' },
  logoutBtn: { flexDirection: 'row', alignItems: 'center', gap: 10, margin: 16, backgroundColor: '#fff', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#fee2e2' },
  logoutText: { fontSize: 15, fontWeight: '700', color: '#ef4444' },
});

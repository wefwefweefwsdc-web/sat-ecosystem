import { useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  RefreshControl, ActivityIndicator, Modal, Pressable,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import {
  Bell, ArrowRight,
  GraduationCap, BookOpen, Calculator, FileText, Layers,
  X, Users, Zap, ChevronRight, Brain, Sigma,
} from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import { useAuthStore } from '../../../store/auth';
import { coursesApi } from '../../../services/courses';
import api from '../../../lib/axios';
import { usePlan, PLANS_VISIBLE } from '../../../lib/plan';
import { useColors } from '../../../lib/useColors';

interface FeatureCard {
  title: string;
  sub: string;
  tags: readonly string[];
  bg: string;
  icon: LucideIcon;
  route: string;
}

/**
 * The app is courses, videos and vocabulary only: drills and mock tests were built on
 * questions we may not redistribute, so they left the app (the website keeps its own).
 */
const FEATURE_CARDS: readonly FeatureCard[] = [
  {
    title: 'SAT Words',
    sub: 'Flashcards for the words the SAT uses',
    tags: ['#Vocabulary', '#Daily'],
    bg: '#1E3A8A',
    icon: Brain,
    route: '/(student)/vocab',
  },
  {
    title: 'Math Vocabulary',
    sub: 'The math terms behind every question',
    tags: ['#Math', '#Terms'],
    bg: '#4C1D95',
    icon: Sigma,
    route: '/(student)/math-vocab',
  },
  {
    // Read-only: students are added to a class by their admin, they cannot join one here.
    title: 'My Classes',
    sub: 'Your classes and schedule',
    tags: ['#Groups', '#Live'],
    bg: '#064E3B',
    icon: Users,
    route: '/(student)/classes',
  },
];

const COURSE_ICONS = [GraduationCap, BookOpen, Calculator, FileText, Layers];
const PALETTES = [
  { bg: '#DBEAFE', iconColor: '#2563EB' },
  { bg: '#EDE9FE', iconColor: '#7C3AED' },
  { bg: '#CFFAFE', iconColor: '#0891B2' },
  { bg: '#DCFCE7', iconColor: '#16A34A' },
];

interface Notif {
  id: number; title: string; message: string; type: string;
  is_read: boolean; created_at: string;
}

export default function CoursesScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const user = useAuthStore(s => s.user);
  const qc = useQueryClient();
  const [notifOpen, setNotifOpen] = useState(false);
  const plan = usePlan();
  const C = useColors();

  const { data: courses = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['courses'],
    queryFn: coursesApi.listMyCourses,
  });
  // Only when there is nothing cached to show: a failed background refetch keeps the old list.
  const coursesFailed = isError && courses.length === 0;


  const { data: notifData, isError: notifFailed, refetch: refetchNotifs } = useQuery({
    queryKey: ['notifications'],
    queryFn: () =>
      api
        .get<{ notifications: Notif[]; unread_count: number }>('/analytics/notifications?limit=20')
        .then(r => r.data),
    refetchInterval: 60_000,
  });

  const markRead = useMutation({
    mutationFn: (id: number) => api.post(`/analytics/notifications/${id}/read`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });

  const markAll = useMutation({
    mutationFn: () => api.post('/analytics/notifications/read-all'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });

  const notifications = notifData?.notifications ?? [];
  const unreadCount = notifData?.unread_count ?? 0;
  const firstName = user?.full_name?.split(' ')[0] ?? 'Student';

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 16, paddingBottom: 32 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={isLoading} onRefresh={refetch} tintColor={C.accent} />}
      >
        {/* ── Stats / top bar ── */}
        <View style={styles.topBar}>
          <View style={styles.topRight}>
            <TouchableOpacity
              style={[styles.bellBtn, { backgroundColor: C.surface }]}
              onPress={() => setNotifOpen(true)}
            >
              <Bell size={18} color={C.textSub} />
              {unreadCount > 0 && (
                <View style={styles.bellBadge}>
                  <Text style={styles.bellBadgeText}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
                </View>
              )}
            </TouchableOpacity>
            <View style={styles.avatarCircle}>
              <Text style={styles.avatarLetter}>{firstName[0]?.toUpperCase()}</Text>
            </View>
          </View>
        </View>

        {/* ── Greeting ── */}
        <View style={styles.greetRow}>
          <Text style={[styles.greetName, { color: C.text }]}>Hello, {firstName}</Text>
          <Text style={[styles.greetSub, { color: C.textSub }]}>Ready to push for that 1600?</Text>
        </View>


        {/* ── Upgrade (free plan only) ── */}
        {PLANS_VISIBLE && plan === 'free' && (
          <TouchableOpacity
            style={styles.upgradeCard}
            onPress={() => router.push('/(student)/plans')}
            activeOpacity={0.88}
          >
            <View style={styles.upgradeIcon}>
              <Zap size={20} color="#FFFFFF" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.upgradeTitle}>Unlock every lesson</Text>
              <Text style={styles.upgradeSub}>Get Standard: all courses, videos and AI help</Text>
            </View>
            <ChevronRight size={20} color="#FFFFFF" />
          </TouchableOpacity>
        )}

        {/* ── My Courses ── */}
        {!isLoading && courses.length > 0 && (
          <Text style={[styles.sectionHeader, { color: C.text }]}>My Courses</Text>
        )}

        {isLoading && (
          <ActivityIndicator size="large" color={C.accent} style={{ marginTop: 32 }} />
        )}

        {coursesFailed && (
          <View style={styles.empty}>
            <Text style={[styles.emptyTitle, { color: C.text }]}>Couldn't load your courses</Text>
            <TouchableOpacity
              style={styles.retryBtn}
              onPress={() => refetch()}
              activeOpacity={0.85}
            >
              <Text style={styles.retryBtnText}>Retry</Text>
            </TouchableOpacity>
          </View>
        )}

        {courses.map((item: any, index: number) => {
          const pal = PALETTES[index % PALETTES.length];
          const Icon = COURSE_ICONS[index % COURSE_ICONS.length];
          return (
            <TouchableOpacity
              key={item.id}
              style={[styles.courseCard, { backgroundColor: C.surface, shadowColor: C.text }]}
              activeOpacity={0.85}
              onPress={() => router.push(`/(student)/courses/${item.id}`)}
            >
              <View style={[styles.courseIconWrap, { backgroundColor: pal.bg }]}>
                <Icon size={22} color={pal.iconColor} />
              </View>
              <View style={styles.courseInfo}>
                <Text style={[styles.courseTitle, { color: C.text }]} numberOfLines={2}>
                  {item.title}
                </Text>
                <Text style={[styles.courseMeta, { color: C.textSub }]}>{item.topic_count} topics</Text>
              </View>
              <ArrowRight size={18} color={C.textMuted} />
            </TouchableOpacity>
          );
        })}

        {!isLoading && !coursesFailed && courses.length === 0 && (
          <View style={styles.empty}>
            <Text style={styles.emptyEmoji}>📚</Text>
            <Text style={[styles.emptyTitle, { color: C.text }]}>No courses yet</Text>
            <Text style={[styles.emptyText, { color: C.textSub }]}>
              Your enrolled courses will appear here.
            </Text>
          </View>
        )}
        {/* ── Learn ── */}
        <Text style={[styles.sectionHeader, { color: C.text, marginTop: 6 }]}>Vocabulary & classes</Text>

        {FEATURE_CARDS.map((fc, i) => {
          const Icon = fc.icon;
          return (
            <TouchableOpacity
              key={i}
              style={[styles.featureCard, { backgroundColor: fc.bg }]}
              onPress={() => router.push(fc.route as any)}
              activeOpacity={0.88}
            >
              <View style={styles.featureLeft}>
                <Text style={styles.featureTitle}>{fc.title}</Text>
                <Text style={styles.featureSub}>{fc.sub}</Text>
                <View style={styles.chipRow}>
                  {fc.tags.map(tag => (
                    <View key={tag} style={styles.chip}>
                      <Text style={styles.chipText}>{tag}</Text>
                    </View>
                  ))}
                </View>
              </View>
              <View style={styles.featureDecor}>
                <Icon size={44} color="rgba(255,255,255,0.85)" />
              </View>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {/* ── Notifications modal ── */}
      <Modal
        visible={notifOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setNotifOpen(false)}
      >
        <Pressable style={styles.modalOverlay} onPress={() => setNotifOpen(false)}>
          <Pressable
            style={[styles.modalSheet, { backgroundColor: C.surface }]}
            onPress={e => e.stopPropagation()}
          >
            <View style={[styles.modalHeader, { borderBottomColor: C.border }]}>
              <Text style={[styles.modalTitle, { color: C.text }]}>Notifications</Text>
              <View style={styles.modalHeaderRight}>
                {unreadCount > 0 && (
                  <TouchableOpacity onPress={() => markAll.mutate()}>
                    <Text style={[styles.markAllText, { color: C.accent }]}>Mark all read</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  onPress={() => setNotifOpen(false)}
                  style={[styles.closeBtn, { backgroundColor: C.surfaceAlt }]}
                >
                  <X size={18} color={C.textSub} />
                </TouchableOpacity>
              </View>
            </View>

            <ScrollView style={styles.notifList} showsVerticalScrollIndicator={false}>
              {notifications.length === 0 && (
                <View style={styles.notifEmpty}>
                  {notifFailed ? (
                    <>
                      <Text style={[styles.notifEmptyText, { color: C.textMuted }]}>Couldn't load notifications</Text>
                      <TouchableOpacity onPress={() => refetchNotifs()} style={{ marginTop: 10 }}>
                        <Text style={[styles.markAllText, { color: C.accent }]}>Retry</Text>
                      </TouchableOpacity>
                    </>
                  ) : (
                    <Text style={[styles.notifEmptyText, { color: C.textMuted }]}>No notifications yet</Text>
                  )}
                </View>
              )}
              {notifications.map((n: Notif) => (
                <TouchableOpacity
                  key={n.id}
                  style={[
                    styles.notifItem,
                    { borderBottomColor: C.border },
                    !n.is_read && { backgroundColor: C.accentSoft },
                  ]}
                  onPress={() => !n.is_read && markRead.mutate(n.id)}
                  activeOpacity={0.75}
                >
                  {!n.is_read && <View style={[styles.unreadDot, { backgroundColor: C.accent }]} />}
                  <View style={styles.notifBody}>
                    <Text style={[styles.notifTitle, { color: C.text }]}>{n.title}</Text>
                    <Text style={[styles.notifMessage, { color: C.textSub }]} numberOfLines={2}>
                      {n.message}
                    </Text>
                    <Text style={[styles.notifTime, { color: C.textMuted }]}>
                      {new Date(n.created_at).toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </Text>
                  </View>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, gap: 14 },
  upgradeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 16,
    borderRadius: 18,
    backgroundColor: '#2563EB',
  },
  upgradeIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  upgradeTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
  upgradeSub: { color: 'rgba(255,255,255,0.85)', fontSize: 12, marginTop: 2 },

  /* Top bar */
  topBar: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center' },
  statsLeft: { flexDirection: 'row', gap: 8 },
  statChip: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    borderRadius: 20, paddingHorizontal: 12, paddingVertical: 7,
    shadowOpacity: 0.05, shadowRadius: 4, elevation: 2,
    shadowOffset: { width: 0, height: 1 },
  },
  statNum: { fontSize: 13, fontWeight: '700' },
  topRight: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bellBtn: {
    width: 38, height: 38, borderRadius: 19,
    alignItems: 'center', justifyContent: 'center', position: 'relative',
    shadowOpacity: 0.05, shadowRadius: 4, elevation: 2, shadowOffset: { width: 0, height: 1 },
  },
  bellBadge: {
    position: 'absolute', top: 4, right: 4,
    width: 14, height: 14, borderRadius: 7,
    backgroundColor: '#EF4444', alignItems: 'center', justifyContent: 'center',
  },
  bellBadgeText: { color: '#fff', fontSize: 8, fontWeight: '800' },
  avatarCircle: {
    width: 38, height: 38, borderRadius: 19,
    backgroundColor: '#2563EB', alignItems: 'center', justifyContent: 'center',
  },
  avatarLetter: { color: '#fff', fontSize: 16, fontWeight: '800' },

  /* Greeting */
  greetRow: { gap: 2 },
  greetName: { fontSize: 26, fontWeight: '800', letterSpacing: -0.5 },
  greetSub: { fontSize: 14 },

  /* Upgrade strip */
  upgradeStrip: {
    flexDirection: 'row', alignItems: 'center', gap: 7,
    backgroundColor: '#F5F3FF', borderRadius: 14,
    paddingHorizontal: 14, paddingVertical: 11, borderWidth: 1.5,
  },
  upgradeStripText: { flex: 1, fontSize: 12, fontWeight: '600', color: '#7C3AED' },

  /* Section header */
  sectionHeader: { fontSize: 19, fontWeight: '800', letterSpacing: -0.3 },

  /* Feature cards — Talkpal style */
  featureCard: {
    borderRadius: 24, padding: 22,
    flexDirection: 'row', alignItems: 'center', overflow: 'hidden',
  },
  featureLeft: { flex: 1, gap: 6 },
  featureTitle: { fontSize: 21, fontWeight: '800', color: '#fff', letterSpacing: -0.3 },
  featureSub: { fontSize: 13, color: 'rgba(255,255,255,0.72)', lineHeight: 18 },
  chipRow: { flexDirection: 'row', gap: 6, marginTop: 2 },
  chip: {
    backgroundColor: 'rgba(255,255,255,0.18)', borderRadius: 20,
    paddingHorizontal: 10, paddingVertical: 4,
  },
  chipText: { color: 'rgba(255,255,255,0.9)', fontSize: 11, fontWeight: '600' },
  featureDecor: {
    width: 76, height: 76, borderRadius: 38,
    backgroundColor: 'rgba(255,255,255,0.1)',
    alignItems: 'center', justifyContent: 'center', marginLeft: 14,
  },

  /* Course cards */
  courseCard: {
    borderRadius: 18, padding: 16,
    flexDirection: 'row', alignItems: 'center', gap: 14,
    shadowOpacity: 0.04, shadowRadius: 8, elevation: 2, shadowOffset: { width: 0, height: 2 },
  },
  courseIconWrap: {
    width: 52, height: 52, borderRadius: 14,
    alignItems: 'center', justifyContent: 'center',
  },
  courseInfo: { flex: 1 },
  courseTitle: { fontSize: 15, fontWeight: '700', lineHeight: 21 },
  courseMeta: { fontSize: 12, marginTop: 3 },

  /* Empty */
  empty: { alignItems: 'center', paddingTop: 40 },
  emptyEmoji: { fontSize: 48, marginBottom: 12 },
  emptyTitle: { fontSize: 18, fontWeight: '700' },
  emptyText: { fontSize: 14, marginTop: 4 },
  retryBtn: {
    marginTop: 14, backgroundColor: '#2563EB', borderRadius: 12,
    paddingHorizontal: 28, paddingVertical: 11,
  },
  retryBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },

  /* Notifications modal */
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modalSheet: {
    borderTopLeftRadius: 28, borderTopRightRadius: 28,
    maxHeight: '75%', paddingBottom: 24,
  },
  modalHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingVertical: 18, borderBottomWidth: 1,
  },
  modalTitle: { fontSize: 18, fontWeight: '800' },
  modalHeaderRight: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  markAllText: { fontSize: 13, fontWeight: '600' },
  closeBtn: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  notifList: { maxHeight: 500 },
  notifEmpty: { alignItems: 'center', paddingVertical: 40 },
  notifEmptyText: { fontSize: 15 },
  notifItem: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 10,
    paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1,
  },
  unreadDot: { width: 8, height: 8, borderRadius: 4, marginTop: 6, flexShrink: 0 },
  notifBody: { flex: 1, gap: 3 },
  notifTitle: { fontSize: 14, fontWeight: '700' },
  notifMessage: { fontSize: 13, lineHeight: 18 },
  notifTime: { fontSize: 11, marginTop: 2 },
});

import {
  View, Text, StyleSheet, ScrollView,
  ActivityIndicator, RefreshControl,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import {
  Users, BookOpen, Calendar, Lock, CheckCircle2, Clock,
} from 'lucide-react-native';
import { classesService, MyGroup } from '../../../services/classes';

function daysUntil(dateStr: string | null): number | null {
  if (!dateStr) return null;
  const diff = new Date(dateStr).getTime() - Date.now();
  return Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)));
}

const DAY_SHORT: Record<string, string> = {
  monday: 'M', tuesday: 'T', wednesday: 'W', thursday: 'Th',
  friday: 'F', saturday: 'Sa', sunday: 'Su',
};

function GroupCard({ group }: { group: MyGroup }) {
  const satDays = daysUntil(group.sat_exam_date);
  const nextLesson = group.lessons.find(l => {
    if (!l.scheduled_date) return false;
    return new Date(l.scheduled_date) >= new Date(new Date().toDateString());
  });

  return (
    <View style={styles.groupCard}>
      <View style={styles.groupCardHeader}>
        <View style={styles.groupIconCircle}>
          <Users size={18} color="#2563EB" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.groupName}>{group.name}</Text>
          {group.teacher_name ? (
            <Text style={styles.groupTeacher}>with {group.teacher_name}</Text>
          ) : null}
        </View>
        {satDays !== null && (
          <View style={styles.satBadge}>
            <Text style={styles.satBadgeNum}>{satDays}</Text>
            <Text style={styles.satBadgeLabel}>days</Text>
          </View>
        )}
      </View>

      <View style={styles.metaRow}>
        {group.course_title ? (
          <View style={styles.metaPill}>
            <BookOpen size={12} color="#6366F1" />
            <Text style={styles.metaPillText}>{group.course_title}</Text>
          </View>
        ) : null}
        {(group.schedule_days ?? []).length > 0 && (
          <View style={styles.metaPill}>
            <Calendar size={12} color="#0891B2" />
            <Text style={styles.metaPillText}>
              {(group.schedule_days ?? []).map(d => DAY_SHORT[d] ?? d).join(' · ')}
            </Text>
          </View>
        )}
      </View>

      {nextLesson ? (
        <View style={styles.nextLessonRow}>
          <Clock size={14} color="#F97316" />
          <Text style={styles.nextLessonText}>
            Next: {nextLesson.name}
            {nextLesson.scheduled_date
              ? ` · ${new Date(nextLesson.scheduled_date).toLocaleDateString('en', { month: 'short', day: 'numeric' })}`
              : ''}
          </Text>
        </View>
      ) : null}

      {group.lessons.length > 0 && (
        <View style={styles.lessonList}>
          <Text style={styles.lessonListTitle}>
            {group.unlocked_lesson_count} lesson{group.unlocked_lesson_count !== 1 ? 's' : ''} unlocked
          </Text>
          {group.lessons.slice(0, 5).map(lesson => {
            const unlocked = lesson.is_unlocked;
            return (
              <View key={lesson.id} style={styles.lessonRow}>
                {unlocked
                  ? <CheckCircle2 size={14} color="#10B981" />
                  : <Lock size={14} color="#CBD5E1" />}
                <Text style={[styles.lessonRowText, !unlocked && styles.lessonRowLocked]} numberOfLines={1}>
                  {lesson.name}
                </Text>
              </View>
            );
          })}
          {group.lessons.length > 5 && (
            <Text style={styles.moreLessons}>+{group.lessons.length - 5} more</Text>
          )}
        </View>
      )}
    </View>
  );
}

export default function ClassesScreen() {
  const insets = useSafeAreaInsets();

  const { data: groups = [], isLoading, refetch } = useQuery({
    queryKey: ['my-groups'],
    queryFn: classesService.myGroups,
  });

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 20, paddingBottom: insets.bottom + 40 }]}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={isLoading} onRefresh={refetch} tintColor="#2563EB" />}
    >
      <View style={styles.pageHeader}>
        <Text style={styles.pageTitle}>My Classes</Text>
        <Text style={styles.pageSub}>Ask your admin to add you to a class</Text>
      </View>

      {isLoading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#2563EB" />
        </View>
      ) : groups.length === 0 ? (
        <View style={styles.emptyState}>
          <Text style={styles.emptyEmoji}>👥</Text>
          <Text style={styles.emptyTitle}>No classes yet</Text>
          <Text style={styles.emptySub}>Ask your admin to add you to a class.</Text>
        </View>
      ) : (
        <>
          <Text style={styles.groupsHeading}>{groups.length} Group{groups.length !== 1 ? 's' : ''}</Text>
          {groups.map(g => <GroupCard key={g.id} group={g} />)}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F0F4FF' },
  content: { paddingHorizontal: 20, gap: 20 },

  pageHeader: { gap: 4 },
  pageTitle: { fontSize: 28, fontWeight: '900', color: '#0F172A' },
  pageSub: { fontSize: 14, color: '#64748B' },

  center: { paddingVertical: 40, alignItems: 'center' },

  emptyState: { alignItems: 'center', paddingVertical: 40, gap: 8 },
  emptyEmoji: { fontSize: 52 },
  emptyTitle: { fontSize: 18, fontWeight: '800', color: '#0F172A' },
  emptySub: { fontSize: 14, color: '#64748B', textAlign: 'center', lineHeight: 20 },

  groupsHeading: { fontSize: 16, fontWeight: '800', color: '#0F172A' },

  groupCard: {
    backgroundColor: '#fff', borderRadius: 20, padding: 18,
    shadowColor: '#2563EB', shadowOpacity: 0.07, shadowRadius: 12, elevation: 3,
    gap: 12,
  },
  groupCardHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  groupIconCircle: {
    width: 40, height: 40, borderRadius: 12, backgroundColor: '#EFF6FF',
    alignItems: 'center', justifyContent: 'center',
  },
  groupName: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  groupTeacher: { fontSize: 13, color: '#64748B', marginTop: 1 },
  satBadge: {
    backgroundColor: '#FEF3C7', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6,
    alignItems: 'center',
  },
  satBadgeNum: { fontSize: 16, fontWeight: '900', color: '#B45309' },
  satBadgeLabel: { fontSize: 9, fontWeight: '700', color: '#B45309' },

  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metaPill: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: '#F1F5F9', borderRadius: 20,
    paddingHorizontal: 10, paddingVertical: 5,
  },
  metaPillText: { fontSize: 12, fontWeight: '600', color: '#334155' },

  nextLessonRow: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#FFF7ED', borderRadius: 10, padding: 10 },
  nextLessonText: { fontSize: 13, color: '#9A3412', fontWeight: '600', flex: 1 },

  lessonList: { gap: 6 },
  lessonListTitle: { fontSize: 12, fontWeight: '700', color: '#64748B', marginBottom: 2 },
  lessonRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  lessonRowText: { fontSize: 13, color: '#0F172A', fontWeight: '500', flex: 1 },
  lessonRowLocked: { color: '#94A3B8' },
  moreLessons: { fontSize: 12, color: '#94A3B8', fontStyle: 'italic' },
});

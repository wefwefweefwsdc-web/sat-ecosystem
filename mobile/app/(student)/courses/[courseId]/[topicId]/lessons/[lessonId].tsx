import { useRevisionVisit } from '../../../../../../store/revision';
import { useEffect } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, Linking } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ExternalLink, Video } from 'lucide-react-native';
import { VideoPlayer } from '../../../../../../components/VideoPlayer';
import { coursesApi } from '../../../../../../services/courses';

export default function LessonScreen() {
  const { courseId, topicId, lessonId } = useLocalSearchParams<{
    courseId: string; topicId: string; lessonId: string;
  }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const { data: topic, isLoading, isError, refetch } = useQuery({
    queryKey: ['topic', courseId, topicId],
    queryFn: () => coursesApi.getTopic(Number(courseId), Number(topicId)),
    enabled: !!courseId && !!topicId,
  });

  const lesson = topic?.lessons.find(l => l.id === Number(lessonId));

  useRevisionVisit(lesson?.title, `/(student)/courses/${courseId}/${topicId}/lessons/${lessonId}`, 'lesson');

  // Mark lesson complete on mount (fire-and-forget)
  useEffect(() => {
    if (!courseId || !topicId || !lessonId) return;
    coursesApi.completeLesson(Number(courseId), Number(topicId), Number(lessonId)).catch(() => {});
  }, [lessonId]);

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.container}>

        {/* Header */}
        <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
          <TouchableOpacity style={styles.backBtn} onPress={() => router.back()}>
            <ChevronLeft size={22} color="#0F172A" />
          </TouchableOpacity>
          <Text style={styles.title} numberOfLines={2}>
            {isLoading ? 'Loading…' : (lesson?.title ?? 'Lesson')}
          </Text>
        </View>

        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>

          {/* Video block. A failed load says so: "no video" would be a wrong answer. */}
          {isError && !topic ? (
            <View style={styles.noVideo}>
              <Text style={styles.noVideoTitle}>Couldn't load this lesson</Text>
              <TouchableOpacity style={styles.retryBtn} onPress={() => refetch()} activeOpacity={0.8}>
                <Text style={styles.retryBtnText}>Retry</Text>
              </TouchableOpacity>
            </View>
          ) : lesson?.video_url ? (
            <View style={styles.videoBlock}>
              <VideoPlayer url={lesson.video_url} />
              {/* Fallback for error 153 / embedding blocked */}
              <TouchableOpacity
                style={styles.openBtn}
                onPress={() => Linking.openURL(lesson.video_url!).catch(() => {})}
                activeOpacity={0.7}
              >
                <ExternalLink size={14} color="#2563EB" />
                <Text style={styles.openBtnText}>Video not playing? Open in browser</Text>
              </TouchableOpacity>
            </View>
          ) : !isLoading ? (
            <View style={styles.noVideo}>
              <Video size={44} color="#CBD5E1" strokeWidth={1.5} />
              <Text style={styles.noVideoTitle}>No video available</Text>
              <Text style={styles.noVideoSub}>This lesson doesn't have a video yet.</Text>
            </View>
          ) : null}

          {/* Description */}
          {lesson?.description ? (
            <Text style={styles.description}>{lesson.description}</Text>
          ) : null}
        </ScrollView>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },

  header: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: 16, paddingBottom: 16,
    backgroundColor: '#fff',
    borderBottomWidth: 1, borderBottomColor: '#F1F5F9',
  },
  backBtn: {
    width: 36, height: 36, borderRadius: 10,
    backgroundColor: '#F8FAFF', alignItems: 'center', justifyContent: 'center',
  },
  title: { flex: 1, fontSize: 17, fontWeight: '700', color: '#0F172A' },

  content: { padding: 16, paddingBottom: 48 },

  videoBlock: { gap: 10 },

  openBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, paddingVertical: 10,
  },
  openBtnText: { fontSize: 13, color: '#2563EB', fontWeight: '600' },

  noVideo: {
    backgroundColor: '#F8FAFF', borderRadius: 20,
    padding: 44, alignItems: 'center', gap: 12, marginBottom: 16,
  },
  noVideoTitle: { fontSize: 16, fontWeight: '700', color: '#0F172A' },
  noVideoSub: { fontSize: 13, color: '#64748B', textAlign: 'center' },
  retryBtn: { backgroundColor: '#2563EB', borderRadius: 12, paddingHorizontal: 28, paddingVertical: 11 },
  retryBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },

  description: { fontSize: 15, color: '#374151', lineHeight: 24, marginTop: 16 },
});

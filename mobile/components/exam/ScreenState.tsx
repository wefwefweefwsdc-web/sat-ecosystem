import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import type { AppColors } from '../../lib/colors';

/** The loading spinner, or the "didn't load" card with Retry and Back, on a themed page. */
export function ScreenState({
  C, loading, message, onRetry, onBack, backLabel = 'Go back', retryLabel = 'Retry',
}: {
  C: AppColors;
  loading?: boolean;
  message?: string;
  onRetry?: () => void;
  onBack?: () => void;
  backLabel?: string;
  retryLabel?: string;
}) {
  return (
    <View style={[styles.center, { backgroundColor: C.bg }]}>
      {loading ? (
        <ActivityIndicator size="large" color={C.accent} />
      ) : (
        <>
          <Text style={[styles.msg, { color: C.text }]}>{message}</Text>
          {onRetry ? (
            <Pressable onPress={onRetry} style={[styles.retry, { backgroundColor: C.accent }]}>
              <Text style={styles.retryText}>{retryLabel}</Text>
            </Pressable>
          ) : null}
          {onBack ? (
            <Pressable onPress={onBack} style={styles.back} hitSlop={8}>
              <Text style={[styles.backText, { color: C.textSub }]}>{backLabel}</Text>
            </Pressable>
          ) : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  msg: { fontSize: 15, fontWeight: '600', textAlign: 'center' },
  retry: { borderRadius: 12, paddingHorizontal: 28, paddingVertical: 12, marginTop: 16 },
  retryText: { color: '#fff', fontWeight: '800', fontSize: 14 },
  back: { marginTop: 12, padding: 6 },
  backText: { fontWeight: '700', fontSize: 14 },
});

import { useEffect, useRef } from 'react';
import { View, Text, StyleSheet, Animated } from 'react-native';

export default function Index() {
  const opacity = useRef(new Animated.Value(0)).current;
  const lineWidth = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.sequence([
      Animated.timing(opacity, { toValue: 1, duration: 400, useNativeDriver: true }),
      Animated.timing(lineWidth, { toValue: 1, duration: 900, useNativeDriver: false }),
    ]).start();
  }, []);

  return (
    <View style={styles.container}>
      <Animated.View style={[styles.center, { opacity }]}>
        <Text style={styles.logo}>SAT</Text>
        <Text style={styles.sub}>Islomxon</Text>
        <View style={styles.track}>
          <Animated.View
            style={[
              styles.bar,
              {
                width: lineWidth.interpolate({
                  inputRange: [0, 1],
                  outputRange: ['0%', '100%'],
                }),
              },
            ]}
          />
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  center: { alignItems: 'center', gap: 4 },
  logo: { fontSize: 52, fontWeight: '900', color: '#0F172A', letterSpacing: -1 },
  sub: {
    fontSize: 14, fontWeight: '500', color: '#94A3B8',
    letterSpacing: 3, textTransform: 'uppercase',
  },
  track: {
    marginTop: 36, width: 48, height: 2,
    backgroundColor: '#F1F5F9', borderRadius: 1, overflow: 'hidden',
  },
  bar: { height: 2, backgroundColor: '#2563EB', borderRadius: 1 },
});

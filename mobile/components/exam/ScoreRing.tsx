import { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Animated, Easing } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import type { AppColors } from '../../lib/colors';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

/** The percentage as a ring that fills and a number that counts up to it. */
export function ScoreRing({
  pct, color, C, size = 168, caption,
}: { pct: number; color: string; C: AppColors; size?: number; caption?: string }) {
  const stroke = 14;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const value = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState(0);
  const target = Math.max(0, Math.min(100, Math.round(pct)));

  useEffect(() => {
    const id = value.addListener(({ value: v }) => setShown(Math.round(v)));
    Animated.timing(value, {
      toValue: target, duration: 900, easing: Easing.out(Easing.cubic), useNativeDriver: false,
    }).start();
    return () => value.removeListener(id);
  }, [target, value]);

  const offset = value.interpolate({ inputRange: [0, 100], outputRange: [circ, 0] });

  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={C.surfaceAlt} strokeWidth={stroke} fill="none" />
        <AnimatedCircle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          fill="none"
          strokeDasharray={`${circ} ${circ}`}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </Svg>
      <Text style={[styles.pct, { color: C.text }]}>{shown}%</Text>
      {caption ? <Text style={[styles.caption, { color: C.textSub }]}>{caption}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  pct: { fontSize: 40, fontWeight: '900', letterSpacing: -1, fontVariant: ['tabular-nums'] },
  caption: { fontSize: 13, fontWeight: '700', marginTop: 2 },
});

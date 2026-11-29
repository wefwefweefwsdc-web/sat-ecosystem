import { useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, Animated, type LayoutChangeEvent } from 'react-native';
import type { AppColors } from '../../lib/colors';

/** A segmented control whose pill slides to the chosen tab. */
export function Segmented<T extends string>({
  options, value, onChange, C, dark,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  C: AppColors;
  dark: boolean;
}) {
  const [w, setW] = useState(0);
  const idx = Math.max(0, options.findIndex(o => o.value === value));
  const x = useRef(new Animated.Value(0)).current;
  const seg = w ? (w - 8) / options.length : 0;

  useEffect(() => {
    Animated.spring(x, { toValue: idx * seg, useNativeDriver: true, speed: 18, bounciness: 4 }).start();
  }, [idx, seg, x]);

  const onLayout = (e: LayoutChangeEvent) => {
    const nw = e.nativeEvent.layout.width;
    if (nw !== w) {
      setW(nw);
      x.setValue(idx * ((nw - 8) / options.length));
    }
  };

  return (
    <View onLayout={onLayout} style={[styles.wrap, { backgroundColor: C.surfaceAlt }]}>
      {seg ? (
        <Animated.View
          style={[styles.pill, {
            width: seg,
            backgroundColor: dark ? C.surface : '#fff',
            transform: [{ translateX: x }],
          }, !dark && styles.shadow]}
        />
      ) : null}
      {options.map(o => {
        const on = o.value === value;
        return (
          <Pressable key={o.value} onPress={() => onChange(o.value)} style={styles.btn}>
            <Text style={[styles.text, { color: on ? C.text : C.textSub }]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', borderRadius: 14, padding: 4 },
  pill: { position: 'absolute', top: 4, bottom: 4, left: 4, borderRadius: 11 },
  shadow: { shadowColor: '#0F172A', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.1, shadowRadius: 3, elevation: 2 },
  btn: { flex: 1, paddingVertical: 10, alignItems: 'center' },
  text: { fontSize: 14, fontWeight: '700' },
});

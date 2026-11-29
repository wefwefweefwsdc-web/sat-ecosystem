import { useEffect, useRef } from 'react';
import { Animated, type StyleProp, type ViewStyle } from 'react-native';

/** Rises and fades in on mount; `index` staggers a list so rows arrive one after another. */
export function FadeIn({ index = 0, style, children }: {
  index?: number;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(v, {
      toValue: 1, duration: 320, delay: Math.min(index, 8) * 45, useNativeDriver: true,
    }).start();
  }, [v, index]);
  return (
    <Animated.View
      style={[style, {
        opacity: v,
        transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }],
      }]}
    >
      {children}
    </Animated.View>
  );
}

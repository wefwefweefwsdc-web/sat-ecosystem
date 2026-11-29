import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, View, Text } from "react-native";

export function DomlaBadge() {
  const movement = useRef(new Animated.Value(0)).current;
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (alive) setReduced(value);
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduced,
    );
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  useEffect(() => {
    if (reduced) {
      movement.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(movement, {
          toValue: -3,
          duration: 1400,
          useNativeDriver: true,
        }),
        Animated.timing(movement, {
          toValue: 0,
          duration: 1400,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [reduced, movement]);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
      <Animated.View
        style={{
          transform: [{ translateY: movement }],
          width: 24,
          height: 23,
          borderRadius: 7,
          backgroundColor: "#c4f1e0",
          justifyContent: "center",
          alignItems: "center",
        }}
      >
        <View style={{ flexDirection: "row", gap: 5 }}>
          <View
            style={{
              width: 3,
              height: 5,
              borderRadius: 2,
              backgroundColor: "#17263f",
            }}
          />
          <View
            style={{
              width: 3,
              height: 5,
              borderRadius: 2,
              backgroundColor: "#17263f",
            }}
          />
        </View>
        <View
          style={{
            width: 6,
            height: 3,
            borderBottomWidth: 1,
            borderBottomColor: "#17263f",
            borderRadius: 3,
            marginTop: 2,
          }}
        />
      </Animated.View>
      <Text style={{ color: "#c4f1e0", fontSize: 13, fontWeight: "800" }}>
        Domla
      </Text>
    </View>
  );
}

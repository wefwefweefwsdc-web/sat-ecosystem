import { useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, Animated, PanResponder, Easing, Dimensions } from 'react-native';
import { ChevronLeft, ChevronRight, Shuffle, Check, RotateCcw, Repeat } from 'lucide-react-native';
import type { AppColors } from '../../lib/colors';

export interface DeckWord {
  id: number;
  word: string;
  definition: string;
  part_of_speech?: string | null;
  example_sentence?: string | null;
}

const W = Dimensions.get('window').width;
const SWIPE = 70;

const indices = (n: number) => Array.from({ length: n }, (_, i) => i);
function shuffled(n: number) {
  const a = indices(n);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Flashcards: tap the card to flip it, swipe it (or use the arrows) for the next one. Each card is
 * keyed by its word, so a new card always arrives face up, never showing the next word's meaning
 * while the old one flips back.
 */
export function FlashDeck({
  words, C, dark, accent, mastered, onMaster,
}: {
  words: DeckWord[];
  C: AppColors;
  dark: boolean;
  accent: string;
  /** With these two the middle button is "Got it"; without them it flips the card. */
  mastered?: Set<number>;
  onMaster?: (id: number) => void;
}) {
  const [order, setOrder] = useState(() => indices(words.length));
  const [pos, setPos] = useState(0);
  const [dir, setDir] = useState<1 | -1 | 0>(0);
  const [flipped, setFlipped] = useState(false);
  const [isShuffled, setIsShuffled] = useState(false);

  // A refetch can change the list; start over rather than point past its end.
  useEffect(() => {
    setOrder(indices(words.length));
    setPos(0);
    setDir(0);
    setFlipped(false);
    setIsShuffled(false);
  }, [words]);

  const progress = useRef(new Animated.Value(0)).current;
  const n = words.length;
  useEffect(() => {
    Animated.timing(progress, {
      toValue: n ? (pos + 1) / n : 0, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: false,
    }).start();
  }, [pos, n, progress]);

  const word = words[order[pos]] ?? words[0];
  if (!word) return null;

  const go = (d: 1 | -1) => {
    const next = pos + d;
    if (next < 0 || next >= n) return;
    setDir(d);
    setFlipped(false);
    setPos(next);
  };
  const restart = (mix: boolean) => {
    setOrder(mix ? shuffled(n) : indices(n));
    setIsShuffled(mix);
    setDir(0);
    setFlipped(false);
    setPos(0);
  };

  const last = pos === n - 1;
  const isMastered = mastered?.has(word.id) ?? false;

  return (
    <View style={styles.wrap}>
      <View style={styles.topRow}>
        <Text style={[styles.counter, { color: C.textSub }]}>
          <Text style={{ color: C.text, fontWeight: '800' }}>{pos + 1}</Text> / {n}
          {mastered ? `  ·  ${mastered.size} mastered` : ''}
        </Text>
        <Pressable
          onPress={() => restart(!isShuffled)}
          hitSlop={8}
          style={[styles.shuffle, { backgroundColor: isShuffled ? accent + '22' : C.surfaceAlt }]}
        >
          <Shuffle size={14} color={isShuffled ? accent : C.textSub} />
          <Text style={[styles.shuffleText, { color: isShuffled ? accent : C.textSub }]}>
            {isShuffled ? 'Shuffled' : 'Shuffle'}
          </Text>
        </Pressable>
      </View>
      <View style={[styles.track, { backgroundColor: C.surfaceAlt }]}>
        <Animated.View
          style={[styles.fill, {
            backgroundColor: accent,
            width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }),
          }]}
        />
      </View>

      <View style={styles.stage}>
        {/* The card underneath: a hint that there is more to swipe to. */}
        {!last ? (
          <View style={[styles.under, { backgroundColor: C.surface, borderColor: C.border }]} />
        ) : null}
        <SwipeCard
          key={`${word.id}-${pos}`}
          word={word}
          flipped={flipped}
          onFlip={() => setFlipped(f => !f)}
          enterFrom={dir}
          canPrev={pos > 0}
          canNext={!last}
          onPrev={() => go(-1)}
          onNext={() => go(1)}
          C={C}
          dark={dark}
          accent={accent}
          isMastered={isMastered}
        />
      </View>

      <View style={styles.controls}>
        <RoundBtn C={C} disabled={pos === 0} onPress={() => go(-1)}>
          <ChevronLeft size={22} color={pos === 0 ? C.textMuted : C.text} />
        </RoundBtn>

        {onMaster ? (
          <Pressable
            onPress={() => { if (!isMastered) onMaster(word.id); if (!last) setTimeout(() => go(1), 180); }}
            style={({ pressed }) => [
              styles.main,
              { backgroundColor: isMastered ? '#10B981' : accent },
              pressed && styles.pressed,
            ]}
          >
            <Check size={18} color="#fff" strokeWidth={3} />
            <Text style={styles.mainText}>{isMastered ? 'Mastered' : 'Got it'}</Text>
          </Pressable>
        ) : (
          <Pressable
            onPress={() => setFlipped(f => !f)}
            style={({ pressed }) => [styles.main, { backgroundColor: accent }, pressed && styles.pressed]}
          >
            <Repeat size={17} color="#fff" />
            <Text style={styles.mainText}>{flipped ? 'Show word' : 'Show meaning'}</Text>
          </Pressable>
        )}

        {last ? (
          <RoundBtn C={C} onPress={() => restart(isShuffled)}>
            <RotateCcw size={19} color={C.text} />
          </RoundBtn>
        ) : (
          <RoundBtn C={C} onPress={() => go(1)}>
            <ChevronRight size={22} color={C.text} />
          </RoundBtn>
        )}
      </View>
      <Text style={[styles.hint, { color: C.textMuted }]}>
        {last ? 'Last card. ↻ starts the deck again.' : 'Tap the card to flip it · swipe for the next one'}
      </Text>
    </View>
  );
}

function RoundBtn({ C, disabled, onPress, children }: {
  C: AppColors; disabled?: boolean; onPress: () => void; children: React.ReactNode;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      style={({ pressed }) => [
        styles.round,
        { backgroundColor: C.surface, borderColor: C.border, opacity: disabled ? 0.45 : 1 },
        pressed && styles.pressed,
      ]}
    >
      {children}
    </Pressable>
  );
}

function SwipeCard({
  word, flipped, onFlip, enterFrom, canPrev, canNext, onPrev, onNext, C, dark, accent, isMastered,
}: {
  word: DeckWord; flipped: boolean; onFlip: () => void; enterFrom: 1 | -1 | 0;
  canPrev: boolean; canNext: boolean; onPrev: () => void; onNext: () => void;
  C: AppColors; dark: boolean; accent: string; isMastered: boolean;
}) {
  const flip = useRef(new Animated.Value(0)).current;
  const x = useRef(new Animated.Value(enterFrom * 70)).current;
  const fade = useRef(new Animated.Value(enterFrom ? 0 : 1)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.spring(x, { toValue: 0, useNativeDriver: true, speed: 16, bounciness: 5 }),
      Animated.timing(fade, { toValue: 1, duration: 200, useNativeDriver: true }),
    ]).start();
  }, [x, fade]);

  useEffect(() => {
    Animated.timing(flip, {
      toValue: flipped ? 1 : 0, duration: 380, easing: Easing.out(Easing.cubic), useNativeDriver: true,
    }).start();
  }, [flipped, flip]);

  // The responder is made once; it reads the current props through this.
  const live = useRef({ canPrev, canNext, onPrev, onNext });
  live.current = { canPrev, canNext, onPrev, onNext };

  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 10 && Math.abs(g.dx) > Math.abs(g.dy) * 1.4,
    onPanResponderMove: (_, g) => {
      const l = live.current;
      // Resist at the ends of the deck.
      const blocked = (g.dx > 0 && !l.canPrev) || (g.dx < 0 && !l.canNext);
      x.setValue(blocked ? g.dx * 0.25 : g.dx);
    },
    onPanResponderRelease: (_, g) => {
      const l = live.current;
      if ((g.dx < -SWIPE || g.vx < -0.7) && l.canNext) {
        Animated.timing(x, { toValue: -W, duration: 170, useNativeDriver: true }).start(() => l.onNext());
      } else if ((g.dx > SWIPE || g.vx > 0.7) && l.canPrev) {
        Animated.timing(x, { toValue: W, duration: 170, useNativeDriver: true }).start(() => l.onPrev());
      } else {
        Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 8 }).start();
      }
    },
    onPanResponderTerminate: () => {
      Animated.spring(x, { toValue: 0, useNativeDriver: true }).start();
    },
  })).current;

  const tilt = x.interpolate({ inputRange: [-W, 0, W], outputRange: ['-10deg', '0deg', '10deg'] });
  const frontRot = flip.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] });
  const backRot = flip.interpolate({ inputRange: [0, 1], outputRange: ['180deg', '360deg'] });
  const squeeze = flip.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 0.95, 1] });
  const shadow = dark ? null : styles.shadow;

  return (
    <Animated.View
      {...pan.panHandlers}
      style={[styles.cardWrap, { opacity: fade, transform: [{ translateX: x }, { rotate: tilt }, { scale: squeeze }] }]}
    >
      <Pressable onPress={onFlip} style={StyleSheet.absoluteFill}>
        <Animated.View
          style={[styles.face, shadow, {
            backgroundColor: C.surface, borderColor: C.border,
            transform: [{ perspective: 1200 }, { rotateY: frontRot }],
          }]}
        >
          <View style={styles.faceTop}>
            {word.part_of_speech ? (
              <View style={[styles.pos, { backgroundColor: C.surfaceAlt }]}>
                <Text style={[styles.posText, { color: C.textSub }]}>{word.part_of_speech}</Text>
              </View>
            ) : <View />}
            {isMastered ? (
              <View style={[styles.pos, { backgroundColor: '#10B98122' }]}>
                <Text style={[styles.posText, { color: '#10B981' }]}>✓ Mastered</Text>
              </View>
            ) : null}
          </View>
          <Text style={[styles.word, { color: C.text }]} adjustsFontSizeToFit numberOfLines={3}>{word.word}</Text>
          <Text style={[styles.tap, { color: C.textMuted }]}>Tap to see the meaning</Text>
        </Animated.View>

        <Animated.View
          style={[styles.face, shadow, {
            backgroundColor: dark ? C.surfaceAlt : C.accentSoft, borderColor: accent + '55',
            transform: [{ perspective: 1200 }, { rotateY: backRot }],
          }]}
        >
          <Text style={[styles.kicker, { color: accent }]}>{word.word}</Text>
          <Text style={[styles.def, { color: C.text }]} adjustsFontSizeToFit numberOfLines={8}>{word.definition}</Text>
          {word.example_sentence ? (
            <View style={[styles.example, { borderLeftColor: accent }]}>
              <Text style={[styles.exampleText, { color: C.textSub }]} numberOfLines={4}>
                “{word.example_sentence}”
              </Text>
            </View>
          ) : null}
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, gap: 12 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  counter: { fontSize: 13, fontWeight: '600' },
  shuffle: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999 },
  shuffleText: { fontSize: 12, fontWeight: '700' },
  track: { height: 5, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 5, borderRadius: 3 },
  stage: { flex: 1, minHeight: 260, maxHeight: 460, marginTop: 6 },
  under: {
    position: 'absolute', left: 14, right: 14, top: 14, bottom: -8, borderRadius: 26, borderWidth: 1, opacity: 0.6,
  },
  cardWrap: { flex: 1 },
  face: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 26, borderWidth: 1, padding: 24,
    alignItems: 'center', justifyContent: 'center', gap: 14,
    backfaceVisibility: 'hidden',
  },
  shadow: { shadowColor: '#0F172A', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.08, shadowRadius: 20, elevation: 4 },
  faceTop: { position: 'absolute', top: 18, left: 18, right: 18, flexDirection: 'row', justifyContent: 'space-between' },
  pos: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  posText: { fontSize: 12, fontWeight: '700', fontStyle: 'italic' },
  word: { fontSize: 34, fontWeight: '900', textAlign: 'center', letterSpacing: -0.5 },
  tap: { position: 'absolute', bottom: 20, fontSize: 12, fontWeight: '600' },
  kicker: { fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 1 },
  def: { fontSize: 20, fontWeight: '600', textAlign: 'center', lineHeight: 28 },
  example: { borderLeftWidth: 3, paddingLeft: 12, alignSelf: 'stretch' },
  exampleText: { fontSize: 14, fontStyle: 'italic', lineHeight: 20 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 10 },
  round: { width: 52, height: 52, borderRadius: 26, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  main: {
    flex: 1, height: 52, borderRadius: 26, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
  },
  mainText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  pressed: { opacity: 0.85, transform: [{ scale: 0.97 }] },
  hint: { textAlign: 'center', fontSize: 12, fontWeight: '500' },
});

import { useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet } from 'react-native';
import { Check, X, ChevronDown, ChevronUp } from 'lucide-react-native';
import { MathText } from '../MathText';
import { QuestionImage } from '../QuestionImage';
import { hasOptionBody, hasQuestionBody, hasUsableOptions } from '../../lib/questionValidity';
import type { AppColors } from '../../lib/colors';

/**
 * The shape both question sources share: course homework (`passage: {text}`) and the attempts
 * engine behind unit tests (`passage: {content, title}`).
 */
export interface QuestionLike {
  id: number;
  question_text: string;
  question_type: string;
  question_image_url: string | null;
  options: { id: string; text: string | null; image_url?: string | null }[] | null;
  passage?: { text?: string; content?: string; title?: string | null } | null;
}

export const isGridIn = (q: Pick<QuestionLike, 'question_type'>) =>
  q.question_type === 'student_produced_response';

type Review = { correct: string[]; user: string | null };

interface Props {
  q: QuestionLike;
  C: AppColors;
  dark: boolean;
  answer?: string | null;
  onAnswer?: (value: string | null) => void;
  /** Read-only, with the right answer and the pupil's own marked. */
  review?: Review;
}

const GREEN = '#10B981';
const RED = '#EF4444';

/** One question: passage, stem, picture, then the choices (or a box for a grid-in). */
export function QuestionView({ q, C, dark, answer, onAnswer, review }: Props) {
  const passage = q.passage?.content ?? q.passage?.text ?? '';
  const gridIn = isGridIn(q);
  const usable = hasUsableOptions(q.options, q.question_type);

  return (
    <View style={{ gap: 14 }}>
      {passage ? <Passage text={passage} title={q.passage?.title ?? null} C={C} /> : null}

      {hasQuestionBody(q.question_text, q.question_image_url) ? (
        <MathText
          text={q.question_text}
          style={[styles.stem, { color: C.text }]}
          fontSize={16}
          color={C.text}
        />
      ) : (
        <Text style={[styles.stem, { color: C.textMuted, fontStyle: 'italic' }]}>
          This question has no text. Use the picture or the choices below.
        </Text>
      )}
      {q.question_image_url && !/<img/i.test(q.question_text ?? '') ? (
        <QuestionImage uri={q.question_image_url} />
      ) : null}

      {gridIn ? (
        <GridIn C={C} answer={answer ?? null} onAnswer={onAnswer} review={review} />
      ) : !usable ? (
        <Text style={[styles.note, { color: C.textSub }]}>No answer choices here. Go on to the next one.</Text>
      ) : (
        <View style={{ gap: 10 }}>
          {q.options!.filter(hasOptionBody).map(opt => (
            <Choice
              key={opt.id}
              opt={opt}
              C={C}
              dark={dark}
              selected={(review ? review.user : answer) === opt.id}
              review={review}
              onPress={onAnswer ? () => onAnswer(answer === opt.id ? null : opt.id) : undefined}
            />
          ))}
        </View>
      )}
    </View>
  );
}

function Passage({ text, title, C }: { text: string; title: string | null; C: AppColors }) {
  const long = text.length > 700;
  const [open, setOpen] = useState(!long);
  return (
    <View style={[styles.passage, { backgroundColor: C.surfaceAlt, borderColor: C.border }]}>
      {title ? <Text style={[styles.passageTitle, { color: C.textSub }]}>{title}</Text> : null}
      <View style={!open ? { maxHeight: 180, overflow: 'hidden' } : undefined}>
        <MathText text={text} style={[styles.passageText, { color: C.text }]} fontSize={15} color={C.text} />
      </View>
      {long ? (
        <Pressable onPress={() => setOpen(o => !o)} style={styles.passageToggle} hitSlop={8}>
          <Text style={[styles.passageToggleText, { color: C.accent }]}>{open ? 'Show less' : 'Read the whole passage'}</Text>
          {open ? <ChevronUp size={16} color={C.accent} /> : <ChevronDown size={16} color={C.accent} />}
        </Pressable>
      ) : null}
    </View>
  );
}

function Choice({
  opt, C, dark, selected, review, onPress,
}: {
  opt: NonNullable<QuestionLike['options']>[number];
  C: AppColors;
  dark: boolean;
  selected: boolean;
  review?: Review;
  onPress?: () => void;
}) {
  const isRight = review?.correct.includes(opt.id) ?? false;
  const wrongPick = !!review && selected && !isRight;

  let border: string = C.border;
  let bg: string = C.surface;
  let bubbleBg: string = 'transparent';
  let bubbleBorder: string = C.border;
  let bubbleText: string = C.textSub;
  if (review) {
    if (isRight) {
      border = GREEN; bg = dark ? '#0F2A22' : '#ECFDF5'; bubbleBg = GREEN; bubbleBorder = GREEN; bubbleText = '#fff';
    } else if (wrongPick) {
      border = RED; bg = dark ? '#2D1416' : '#FEF2F2'; bubbleBg = RED; bubbleBorder = RED; bubbleText = '#fff';
    }
  } else if (selected) {
    border = C.accent; bg = C.accentSoft; bubbleBg = C.accent; bubbleBorder = C.accent; bubbleText = '#fff';
  }

  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      style={({ pressed }) => [
        styles.choice,
        { borderColor: border, backgroundColor: bg },
        pressed && { transform: [{ scale: 0.985 }], opacity: 0.92 },
      ]}
    >
      <View style={[styles.bubble, { backgroundColor: bubbleBg, borderColor: bubbleBorder }]}>
        {review && isRight ? <Check size={15} color="#fff" strokeWidth={3} />
          : wrongPick ? <X size={15} color="#fff" strokeWidth={3} />
          : <Text style={[styles.bubbleText, { color: bubbleText }]}>{opt.id}</Text>}
      </View>
      {/* The WebView math renders in would swallow the tap, so it takes none. */}
      <View style={{ flex: 1 }} pointerEvents="none">
        {opt.image_url ? <QuestionImage uri={opt.image_url} style={{ marginBottom: opt.text ? 6 : 0 }} /> : null}
        {opt.text ? (
          <MathText text={opt.text} style={[styles.choiceText, { color: C.text }]} fontSize={15} color={C.text} />
        ) : null}
      </View>
    </Pressable>
  );
}

function GridIn({
  C, answer, onAnswer, review,
}: { C: AppColors; answer: string | null; onAnswer?: (v: string | null) => void; review?: Review }) {
  if (review) {
    const right = review.user != null && review.correct.some(c => c.trim() === review.user!.trim());
    return (
      <View style={[styles.gridReview, { borderColor: C.border, backgroundColor: C.surface }]}>
        <Text style={[styles.gridLabel, { color: C.textSub }]}>Your answer</Text>
        <Text style={[styles.gridValue, { color: review.user ? (right ? GREEN : RED) : C.textMuted }]}>
          {review.user || 'Not answered'}
        </Text>
        <Text style={[styles.gridLabel, { color: C.textSub, marginTop: 10 }]}>Accepted answers</Text>
        <Text style={[styles.gridValue, { color: GREEN }]}>{review.correct.join(', ')}</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: 6 }}>
      <Text style={[styles.gridLabel, { color: C.textSub }]}>Type your answer</Text>
      <TextInput
        value={answer ?? ''}
        onChangeText={t => onAnswer?.(t.trim() ? t : null)}
        placeholder="e.g. 3/4 or 0.75"
        placeholderTextColor={C.textMuted}
        keyboardType="numbers-and-punctuation"
        autoCorrect={false}
        autoCapitalize="none"
        maxLength={12}
        style={[styles.gridInput, { color: C.text, borderColor: answer ? C.accent : C.border, backgroundColor: C.surface }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  stem: { fontSize: 16, lineHeight: 24, fontWeight: '500' },
  note: { fontSize: 14, fontStyle: 'italic', textAlign: 'center', paddingVertical: 16 },
  passage: { borderRadius: 14, borderWidth: 1, padding: 14 },
  passageTitle: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 6 },
  passageText: { fontSize: 15, lineHeight: 23 },
  passageToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 8 },
  passageToggleText: { fontSize: 13, fontWeight: '700' },
  choice: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingVertical: 13, paddingHorizontal: 14, borderWidth: 1.5, borderRadius: 14,
  },
  bubble: {
    width: 30, height: 30, borderRadius: 15, borderWidth: 1.5,
    alignItems: 'center', justifyContent: 'center',
  },
  bubbleText: { fontSize: 13, fontWeight: '800' },
  choiceText: { fontSize: 15, lineHeight: 21 },
  gridInput: {
    borderWidth: 1.5, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 14,
    fontSize: 20, fontWeight: '700', letterSpacing: 1,
  },
  gridReview: { borderWidth: 1, borderRadius: 14, padding: 14 },
  gridLabel: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  gridValue: { fontSize: 18, fontWeight: '800', marginTop: 2 },
});

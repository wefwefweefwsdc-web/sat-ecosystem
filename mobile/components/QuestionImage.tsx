import { useEffect, useState } from 'react';
import { Image, StyleProp, ImageStyle } from 'react-native';
import { resolveMediaUrl } from '../lib/mediaUrl';

interface Props {
  uri: string | null | undefined;
  style?: StyleProp<ImageStyle>;
}

/**
 * Renders a question/option image at its natural aspect ratio.
 *
 * React Native cannot size a remote image without an explicit height, so the
 * dimensions are measured first. Falls back to 16:9 if the probe fails, rather
 * than rendering nothing.
 */
export function QuestionImage({ uri, style }: Props) {
  const resolved = resolveMediaUrl(uri);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);

  useEffect(() => {
    if (!resolved) return;
    let cancelled = false;
    Image.getSize(
      resolved,
      (w, h) => { if (!cancelled && w > 0 && h > 0) setAspectRatio(w / h); },
      () => { if (!cancelled) setAspectRatio(16 / 9); },
    );
    return () => { cancelled = true; };
  }, [resolved]);

  if (!resolved || aspectRatio === null) return null;

  return (
    <Image
      source={{ uri: resolved }}
      style={[{ width: '100%', aspectRatio, borderRadius: 10, marginBottom: 10 }, style]}
      resizeMode="contain"
    />
  );
}

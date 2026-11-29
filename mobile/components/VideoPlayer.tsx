import { useEffect, useState } from 'react';
import { StyleSheet, View, TouchableOpacity, Text, Linking, Image } from 'react-native';
import { WebView } from 'react-native-webview';
import { VideoView, useVideoPlayer } from 'expo-video';
import { PlayCircle } from 'lucide-react-native';

function extractYouTubeId(url: string): string | null {
  const m = url.match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([^&?\s/]+)/,
  );
  return m ? m[1] : null;
}

function extractVimeoId(url: string): string | null {
  const m = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  return m ? m[1] : null;
}

// Keeps the pasted link's own query (an unlisted video's `h=` hash lives there), then pins
// autoplay off and Do Not Track on, replacing any values the link already had for those two.
function vimeoEmbedUrl(url: string, id: string): string {
  const q = url.indexOf('?');
  const kept = q === -1 ? [] : url.slice(q + 1).split('#')[0].split('&')
    .filter(p => p && !/^(autoplay|dnt)(=|$)/i.test(p));
  return `https://player.vimeo.com/video/${id}?${[...kept, 'autoplay=0', 'dnt=1'].join('&')}`;
}

interface Props {
  url: string;
  style?: object;
}

function FallbackButton({ url }: { url: string }) {
  return (
    <TouchableOpacity
      style={styles.fallback}
      onPress={() => Linking.openURL(url).catch(() => {})}
      activeOpacity={0.8}
    >
      <PlayCircle size={32} color="#fff" />
      <Text style={styles.fallbackTitle}>Tap to watch video</Text>
      <Text style={styles.fallbackSub}>Opens in browser</Text>
    </TouchableOpacity>
  );
}

function NativeVideo({ url, style }: Props) {
  const [failed, setFailed] = useState(false);
  const player = useVideoPlayer(url, (p) => { p.loop = false; });

  // VideoView has no error callback: a source that cannot load shows up as the player's status.
  // The first check catches an error that landed before the listener was attached.
  useEffect(() => {
    if (player.status === 'error') setFailed(true);
    const sub = player.addListener('statusChange', ({ status }) => {
      if (status === 'error') setFailed(true);
    });
    return () => sub.remove();
  }, [player]);

  if (failed) return <FallbackButton url={url} />;

  return (
    <View style={[styles.container, style]}>
      <VideoView
        player={player}
        style={styles.fill}
        fullscreenOptions={{ enable: true }}
      />
    </View>
  );
}

function YouTubeEmbed({ videoId }: { videoId: string }) {
  const [thumbFailed, setThumbFailed] = useState(false);
  // Open directly in YouTube app / browser — avoids error 153 entirely
  return (
    <TouchableOpacity
      style={styles.ytThumb}
      onPress={() => Linking.openURL(`https://youtu.be/${videoId}`).catch(() => {})}
      activeOpacity={0.88}
    >
      {!thumbFailed && (
        <Image
          source={{ uri: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg` }}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
          onError={() => setThumbFailed(true)}
        />
      )}
      <View style={[styles.ytOverlay, thumbFailed && styles.ytOverlayFallback]}>
        <View style={styles.ytPlayCircle}>
          <PlayCircle size={52} color="#fff" />
        </View>
        <Text style={styles.ytLabel}>Tap to watch on YouTube</Text>
        {thumbFailed && (
          <Text style={styles.ytVideoId}>youtube.com/watch?v={videoId}</Text>
        )}
      </View>
    </TouchableOpacity>
  );
}

export function VideoPlayer({ url, style }: Props) {
  const ytId = extractYouTubeId(url);
  if (ytId) return <YouTubeEmbed videoId={ytId} />;

  const vimeoId = extractVimeoId(url);
  if (vimeoId) {
    return (
      <View style={[styles.container, style]}>
        <WebView
          source={{ uri: vimeoEmbedUrl(url, vimeoId) }}
          style={styles.fill}
          allowsFullscreenVideo
          javaScriptEnabled
          domStorageEnabled
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
        />
      </View>
    );
  }

  return <NativeVideo url={url} style={style} />;
}

const styles = StyleSheet.create({
  container: {
    width: '100%', aspectRatio: 16 / 9,
    backgroundColor: '#000', borderRadius: 12, overflow: 'hidden',
  },
  fill: { flex: 1 },
  fallback: {
    width: '100%', aspectRatio: 16 / 9,
    backgroundColor: '#1e293b', borderRadius: 12,
    alignItems: 'center', justifyContent: 'center', gap: 8,
  },
  fallbackTitle: { color: '#fff', fontSize: 15, fontWeight: '700' },
  fallbackSub: { color: '#94A3B8', fontSize: 12 },

  ytThumb: {
    width: '100%', aspectRatio: 16 / 9,
    backgroundColor: '#0f172a', borderRadius: 12, overflow: 'hidden',
  },
  ytOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center', justifyContent: 'center', gap: 10,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  ytPlayCircle: {
    width: 72, height: 72, borderRadius: 36,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center', justifyContent: 'center',
  },
  ytLabel: {
    color: '#fff', fontSize: 13, fontWeight: '600',
    textShadowColor: 'rgba(0,0,0,0.8)', textShadowRadius: 4,
    textShadowOffset: { width: 0, height: 1 },
  },
  ytOverlayFallback: { backgroundColor: 'rgba(15,23,42,0.9)' },
  ytVideoId: { color: '#93C5FD', fontSize: 11, marginTop: 4, textAlign: 'center' },
});

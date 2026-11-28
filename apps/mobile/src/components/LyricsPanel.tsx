import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { activeLine, parseLrc, type Lyrics } from '@baes/core';
import { useAuth } from '../auth';

// Lyrics in place of the cover on Now Playing: synced lines follow the song
// (tap one to jump there); plain text scrolls. Pasting/syncing is on the web.

const cache = new Map<string, Lyrics>();

export function LyricsPanel({
  trackId,
  positionSec,
  onSeek,
}: {
  trackId: string;
  positionSec: number;
  onSeek: (sec: number) => void;
}) {
  const { client } = useAuth();
  const [lyrics, setLyrics] = useState<Lyrics | null>(cache.get(trackId) ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    const hit = cache.get(trackId);
    setLyrics(hit ?? null);
    if (hit || !client) return;
    let cancelled = false;
    client
      .lyrics(trackId)
      .then((l) => {
        cache.set(trackId, l);
        if (!cancelled) setLyrics(l);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [client, trackId]);

  if (failed) return <Empty text="Couldn't load lyrics." />;
  if (!lyrics) return <Empty text="Looking for lyrics…" />;
  if (lyrics.synced)
    return <Synced lrc={lyrics.synced} positionSec={positionSec} onSeek={onSeek} />;
  if (lyrics.plain) {
    return (
      <ScrollView style={styles.box} contentContainerStyle={styles.plainPad}>
        <Text style={styles.plain}>{lyrics.plain}</Text>
      </ScrollView>
    );
  }
  return <Empty text={'No lyrics for this song yet.\nYou can add them on the web.'} />;
}

function Empty({ text }: { text: string }) {
  return (
    <View style={[styles.box, styles.center]}>
      <Text style={styles.empty}>{text}</Text>
    </View>
  );
}

function Synced({
  lrc,
  positionSec,
  onSeek,
}: {
  lrc: string;
  positionSec: number;
  onSeek: (sec: number) => void;
}) {
  const lines = useMemo(() => parseLrc(lrc), [lrc]);
  const at = activeLine(lines, positionSec + 0.25);
  const scroll = useRef<ScrollView>(null);
  const offsets = useRef<number[]>([]);
  const [boxH, setBoxH] = useState(0);
  const draggedAt = useRef(0);

  useEffect(() => {
    // Leave it alone for a few seconds after the user scrolls.
    if (Date.now() - draggedAt.current < 3000) return;
    const y = offsets.current[Math.max(0, at)];
    if (y !== undefined)
      scroll.current?.scrollTo({ y: Math.max(0, y - boxH * 0.35), animated: true });
  }, [at, boxH]);

  return (
    <ScrollView
      ref={scroll}
      style={styles.box}
      contentContainerStyle={styles.linesPad}
      onLayout={(e) => setBoxH(e.nativeEvent.layout.height)}
      onScrollBeginDrag={() => (draggedAt.current = Date.now())}
      showsVerticalScrollIndicator={false}
    >
      {lines.map((l, i) => (
        <Pressable
          key={i}
          onLayout={(e) => (offsets.current[i] = e.nativeEvent.layout.y)}
          onPress={() => onSeek(l.time)}
        >
          <Text style={[styles.line, i === at ? styles.now : i < at ? styles.past : null]}>
            {l.text || '♪'}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  box: { width: '100%', flex: 1, marginBottom: 12 },
  center: { alignItems: 'center', justifyContent: 'center' },
  empty: { color: '#999', fontSize: 15, textAlign: 'center', lineHeight: 22 },
  plainPad: { paddingVertical: 12 },
  plain: { color: 'rgba(255,255,255,0.88)', fontSize: 20, fontWeight: '700', lineHeight: 30 },
  linesPad: { paddingTop: 40, paddingBottom: 200 },
  line: {
    color: 'rgba(255,255,255,0.3)',
    fontSize: 24,
    fontWeight: '800',
    lineHeight: 31,
    paddingVertical: 6,
  },
  past: { color: 'rgba(255,255,255,0.5)' },
  now: { color: '#fff' },
});

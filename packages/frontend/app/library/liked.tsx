import React, { useMemo } from 'react';
import { StyleSheet, View, Text, Pressable, ScrollView, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useTheme } from '@oxy.so/bloom/theme';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import SEO from '@/components/SEO';
import { TrackRow } from '@/components/TrackRow';
import { LibraryListSkeleton } from '@/components/skeletons';
import { EmptyState, INLINE_EMPTY_STATE } from '@/components/common/EmptyState';
import { useAuthGate } from '@/hooks/useAuthGate';
import { libraryService } from '@/services/libraryService';
import { LIBRARY_TRACKS_QUERY_KEY } from '@/hooks/useLibrary';
import { usePlayerStore } from '@/stores/playerStore';
import { formatTotalDuration } from '@/utils/musicUtils';
import { createTokenStyles } from '@oxy.so/bloom/theme';

/**
 * Liked Songs Screen (`/library/liked`)
 *
 * Lists the authenticated user's liked tracks from `GET /library/tracks`. The
 * heart on each {@link TrackRow} and the player bars share the same React Query
 * library cache, so un-liking here (or anywhere) keeps this list in sync via
 * the `['library', 'tracks']` invalidation wired into the like mutation.
 */
const LikedSongsScreen: React.FC = () => {
  const themed = useThemedStyles();
  const theme = useTheme();
  const router = useRouter();
  const { t } = useTranslation();
  const gate = useAuthGate();
  const { playTrackList, currentTrack, isPlaying } = usePlayerStore();

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: LIBRARY_TRACKS_QUERY_KEY,
    queryFn: () => libraryService.getLikedTracks(),
    enabled: gate.canUsePrivateApi,
  });

  const tracks = data?.tracks ?? [];
  const total = data?.total ?? tracks.length;

  const totalDurationFormatted = useMemo(() => {
    const seconds = tracks.reduce((sum, track) => sum + (track.duration || 0), 0);
    return seconds > 0 ? formatTotalDuration(seconds) : '';
  }, [tracks]);

  const handlePlayAll = () => {
    if (tracks.length > 0) {
      playTrackList(tracks, 0, {
        type: 'library',
        id: 'liked',
        name: 'Liked Songs',
      });
    }
  };

  const handleTrackPress = (index: number) => {
    playTrackList(tracks, index, {
      type: 'library',
      id: 'liked',
      name: 'Liked Songs',
    });
  };

  // Terminal auth failure — bounded by the gate, so this can never sit on a
  // skeleton forever the way an unbounded `isPrivateApiPending` check did.
  if (gate.isTimedOut) {
    return (
      <EmptyState
        tone="surface"
        icon={{ name: 'cloud-offline-outline' }}
        error={{
          title: t('common.sessionUnavailable'),
          message: t('liked.gate.unavailableMessage'),
          onRetry: async () => {
            gate.retry();
          },
        }}
      />
    );
  }

  if (gate.isResolving) {
    return (
      <View style={[themed.surface, styles.centered]}>
        <LibraryListSkeleton count={8} />
      </View>
    );
  }

  if (!gate.canUsePrivateApi) {
    return (
      <View style={[themed.surface, styles.centered]}>
        <Ionicons
          name="lock-closed-outline"
          size={48}
          color={theme.colors.textSecondary}
          style={styles.centeredIcon}
        />
        <Text style={[themed.mutedText, styles.centeredText]}>{t('liked.signedOut')}</Text>
      </View>
    );
  }

  return (
    <>
      <SEO title={t('liked.seo.title')} description={t('liked.seo.description')} />
      <ScrollView
        style={[themed.surface, styles.scrollView]}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.header}>
          <View style={[themed.surface2, styles.coverArt]}>
            <Ionicons name="heart" size={64} color={theme.colors.primaryForeground} />
          </View>
          <View style={styles.headerInfo}>
            <Text style={[themed.mutedText, styles.headerEyebrow]}>{t('common.playlist')}</Text>
            <Text style={[themed.text, styles.headerTitle]}>{t('library.likedSongs')}</Text>
            <Text style={[themed.mutedText, styles.headerMeta]}>
              {isLoading ? '...' : `${total} ${total === 1 ? 'song' : 'songs'}`}
              {totalDurationFormatted ? ` • ${totalDurationFormatted}` : ''}
            </Text>
          </View>
        </View>

        {/* Controls */}
        <View style={styles.controlsContainer}>
          <Pressable
            style={[themed.surface2, styles.playButton]}
            onPress={handlePlayAll}
            disabled={tracks.length === 0}
            accessibilityRole="button"
            accessibilityLabel={t('common.play')}
          >
            <Ionicons name="play" size={28} color={theme.colors.primaryForeground} />
          </Pressable>
        </View>

        {/* Track list */}
        {isLoading ? (
          <View style={styles.trackList}>
            <LibraryListSkeleton count={8} />
          </View>
        ) : isError ? (
          <EmptyState
            containerStyle={styles.inlineState}
            icon={{ name: 'cloud-offline-outline' }}
            error={{
              title: t('liked.errors.load'),
              message: t('liked.errors.message'),
              onRetry: async () => {
                await refetch();
              },
            }}
          />
        ) : tracks.length === 0 ? (
          <View style={styles.centered}>
            <Ionicons
              name="heart-outline"
              size={48}
              color={theme.colors.textSecondary}
              style={styles.centeredIcon}
            />
            <Text style={[themed.mutedText, styles.centeredText]}>{t('liked.empty.title')}</Text>
            <Pressable
              onPress={() => router.push('/search')}
              style={[themed.surface2, styles.findButton]}
            >
              <Text style={[themed.text2, styles.findButtonText]}>{t('liked.empty.action')}</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.trackList}>
            {tracks.map((track, index) => {
              const isCurrentTrack = currentTrack?.id === track.id;
              const isTrackPlaying = isCurrentTrack && isPlaying;
              return (
                <TrackRow
                  key={track.id}
                  track={track}
                  index={index}
                  isCurrentTrack={isCurrentTrack}
                  isTrackPlaying={isTrackPlaying}
                  onPress={() => handleTrackPress(index)}
                  onPlayPress={() => handleTrackPress(index)}
                  showNumber={true}
                />
              );
            })}
          </View>
        )}
      </ScrollView>
    </>
  );
};

const styles = StyleSheet.create({
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 100,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 20,
    padding: 24,
    paddingBottom: 16,
  },
  coverArt: {
    width: 160,
    height: 160,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    ...Platform.select({
      web: {
        maxWidth: 160,
        maxHeight: 160,
      },
    }),
  },
  headerInfo: {
    flex: 1,
    minWidth: 0,
  },
  headerEyebrow: {
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 8,
  },
  headerTitle: {
    fontSize: 42,
    fontWeight: 'bold',
    letterSpacing: -0.5,
    marginBottom: 8,
  },
  headerMeta: {
    fontSize: 14,
  },
  controlsContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingBottom: 16,
    gap: 12,
  },
  playButton: {
    width: 56,
    height: 56,
    borderRadius: 28,
    justifyContent: 'center',
    alignItems: 'center',
    ...Platform.select({
      web: {
        cursor: 'pointer' as const,
      },
    }),
  },
  trackList: {
    paddingHorizontal: 24,
  },
  centered: {
    padding: 48,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  // States rendered INSIDE the scroll view: no `flex: 1` stretch and no opaque
  // background of their own, so they sit inline under the header + controls.
  inlineState: {
    ...INLINE_EMPTY_STATE,
    paddingVertical: 32,
    backgroundColor: 'transparent',
  },
  centeredIcon: {
    opacity: 0.5,
  },
  centeredText: {
    fontSize: 14,
    textAlign: 'center',
  },
  findButton: {
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 20,
    ...Platform.select({
      web: {
        cursor: 'pointer' as const,
      },
    }),
  },
  findButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
});

export default LikedSongsScreen;

const useThemedStyles = createTokenStyles((t) => ({
  surface: { backgroundColor: t.surface },
  mutedText: { color: t.mutedForeground },
  surface2: { backgroundColor: t.primary },
  text: { color: t.foreground },
  text2: { color: t.primaryForeground },
}));

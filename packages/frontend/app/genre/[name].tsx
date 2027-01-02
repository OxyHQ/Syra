import React, { useCallback, useMemo } from 'react';
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { createTokenStyles, useTheme } from '@oxy.so/bloom/theme';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Track } from '@syra/shared-types';
import SEO from '@/components/SEO';
import { TrackRow } from '@/components/TrackRow';
import { EmptyState, INLINE_EMPTY_STATE } from '@/components/common/EmptyState';
import { TrackListSkeleton } from '@/components/skeletons';
import { browseService } from '@/services/browseService';
import { usePlayerStore } from '@/stores/playerStore';

const PAGE_SIZE = 50;

/**
 * A genre (`/genre/<name>`): the playable tracks filed under it, most popular
 * first, paged as the listener scrolls.
 *
 * The `/browse` cards used to send the genre NAME to text search, which matches
 * titles, artists and descriptions — never a track's genre — so "Music" found
 * podcasts and people and no music. A genre is a catalogue filter, not a query,
 * so it has its own view over the same `/browse/genres/:genre/tracks` read the
 * card's play button already used.
 */
const GenreScreen: React.FC = () => {
  const themed = useThemedStyles();
  const { t } = useTranslation();
  const theme = useTheme();
  const params = useLocalSearchParams<{ name: string | string[] }>();
  const genre = (Array.isArray(params.name) ? params.name[0] : params.name)?.trim() ?? '';
  const { playTrackList, startRadio, currentTrack, isPlaying } = usePlayerStore();

  const query = useInfiniteQuery({
    queryKey: ['browse', 'genre', genre, 'tracks'],
    queryFn: ({ pageParam }) =>
      browseService.getGenreTracks(genre, { limit: PAGE_SIZE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) =>
      lastPage.hasMore ? allPages.length * PAGE_SIZE : undefined,
    enabled: genre.length > 0,
    staleTime: 1000 * 60 * 10,
  });

  const tracks = useMemo(
    () => query.data?.pages.flatMap((page) => page.tracks) ?? [],
    [query.data],
  );

  const playFrom = useCallback(
    (track: Track) => {
      const index = Math.max(
        0,
        tracks.findIndex((item) => item.id === track.id),
      );
      playTrackList(tracks, index, { type: 'search', id: genre, name: genre });
    },
    [genre, playTrackList, tracks],
  );

  // A genre is a seed, not a fixed tracklist: play it as a station so it keeps
  // going past the tracks loaded here.
  const playGenre = useCallback(() => {
    void startRadio({ seedType: 'genre', seedId: genre });
  }, [genre, startRadio]);

  const loadMore = useCallback(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) {
      void query.fetchNextPage();
    }
  }, [query]);

  if (query.isLoading) {
    return (
      <View style={[themed.surface, styles.container]}>
        <View style={styles.list}>
          <TrackListSkeleton count={8} />
        </View>
      </View>
    );
  }

  // Only a genre that produced NOTHING fails the whole screen; a later page
  // failing leaves the tracks already on screen.
  if (query.isError && tracks.length === 0) {
    return (
      <EmptyState
        tone="surface"
        icon={{ name: 'cloud-offline-outline' }}
        error={{
          title: t('genre.errors.load'),
          message: t('common.retryHint'),
          onRetry: async () => {
            await query.refetch();
          },
        }}
      />
    );
  }

  return (
    <>
      <SEO
        title={t('genre.seo.title', { genre })}
        description={t('genre.seo.description', { genre })}
      />
      <View style={[themed.surface, styles.container]}>
        <FlatList
          data={tracks}
          keyExtractor={(track) => track.id}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
          onEndReached={loadMore}
          onEndReachedThreshold={0.5}
          renderItem={({ item, index }) => {
            const isCurrentTrack = currentTrack?.id === item.id;
            return (
              <TrackRow
                track={item}
                index={index}
                isCurrentTrack={isCurrentTrack}
                isTrackPlaying={isCurrentTrack && isPlaying}
                onPress={() => playFrom(item)}
                onPlayPress={() => playFrom(item)}
                showNumber
              />
            );
          }}
          ListHeaderComponent={
            <View style={styles.header}>
              <Text style={[themed.mutedText, styles.headerLabel]}>{t('genre.label')}</Text>
              <Text style={[themed.text, styles.headerTitle]} numberOfLines={2}>
                {genre}
              </Text>
              {tracks.length > 0 ? (
                <Pressable
                  style={[themed.primary, styles.playButton]}
                  onPress={playGenre}
                  accessibilityRole="button"
                  accessibilityLabel={t('genre.playGenre', { genre })}
                >
                  <Ionicons name="play" size={18} color={theme.colors.primaryForeground} />
                  <Text style={[themed.primaryText, styles.playLabel]}>{t('common.play')}</Text>
                </Pressable>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            <EmptyState
              containerStyle={styles.state}
              icon={{ name: 'musical-notes-outline' }}
              title={t('genre.empty.title', { genre })}
              subtitle={t('genre.empty.subtitle')}
            />
          }
          ListFooterComponent={
            query.isFetchingNextPage ? (
              <View style={styles.footerSkeleton}>
                <TrackListSkeleton count={3} />
              </View>
            ) : query.isError ? (
              <EmptyState
                containerStyle={styles.state}
                icon={{ name: 'cloud-offline-outline' }}
                error={{
                  title: t('genre.errors.loadMore'),
                  message: t('common.retryHint'),
                  onRetry: async () => {
                    await query.fetchNextPage();
                  },
                }}
              />
            ) : undefined
          }
        />
      </View>
    </>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  list: {
    paddingHorizontal: 24,
    paddingTop: 24,
    paddingBottom: 100,
    gap: 4,
  },
  header: {
    paddingBottom: 24,
  },
  headerLabel: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  headerTitle: {
    fontSize: 36,
    fontWeight: '900',
    letterSpacing: -1,
    marginTop: 4,
  },
  playButton: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 8,
    marginTop: 20,
    paddingVertical: 10,
    paddingHorizontal: 22,
    borderRadius: 999,
    ...Platform.select({
      web: { cursor: 'pointer' as const },
    }),
  },
  playLabel: {
    fontSize: 15,
    fontWeight: '700',
  },
  // `EmptyState` fills a screen by default; inside the list it sizes to content.
  state: {
    ...INLINE_EMPTY_STATE,
    backgroundColor: 'transparent',
    paddingVertical: 32,
  },
  footerSkeleton: {
    paddingTop: 4,
  },
});

export default GenreScreen;

const useThemedStyles = createTokenStyles((t) => ({
  surface: { backgroundColor: t.surface },
  mutedText: { color: t.mutedForeground },
  text: { color: t.foreground },
  primary: { backgroundColor: t.primary },
  primaryText: { color: t.primaryForeground },
}));

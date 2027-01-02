import type React from 'react';
import { useState, useMemo, useCallback } from 'react';
import { StyleSheet, View, TextInput, Text, ScrollView, Pressable } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useTheme, useAmbientTheme } from '@oxy.so/bloom/theme';
import SEO from '@/components/SEO';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, useLocalSearchParams, type Href } from 'expo-router';
import { Image } from 'expo-image';
import { SearchCategory, type SearchUser, type Track } from '@syra/shared-types';
import { searchService } from '@/services/searchService';
import { resolvePodcastArtwork, resolveExternalImageUri } from '@/utils/pickImage';
import { browseService } from '@/services/browseService';
import { MediaCard } from '@/components/MediaCard';
import { GenreCard } from '@/components/GenreCard';
import Avatar from '@/components/Avatar';
import { ResponsiveGrid } from '@/components/ResponsiveGrid';
import { TrackRow } from '@/components/TrackRow';
import { EpisodeRow } from '@/components/EpisodeRow';
import { ExploreSection } from '@/components/ExploreSection';
import { EmptyState, INLINE_EMPTY_STATE } from '@/components/common/EmptyState';
import { GenreGridSkeleton, MediaCardRowSkeleton, TrackListSkeleton } from '@/components/skeletons';
import { usePlayerStore } from '@/stores/playerStore';
import { usePlayEntity } from '@/hooks/usePlayEntity';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { trackArtistsText } from '@/utils/trackArtists';
import { useMediaQuery } from 'react-responsive';
import { createTokenStyles, tokenAlpha } from '@oxy.so/bloom/theme';

/**
 * Syra Search Screen
 * Spotify-like search interface for tracks, albums, artists, and playlists
 */
const SearchScreen: React.FC = () => {
  const themed = useThemedStyles();
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const isMobile = useMediaQuery({ maxWidth: 767 });
  const { playTrackList, playEpisode, currentTrack, currentEpisode, isPlaying } = usePlayerStore();
  // Every playable entity on this screen — album, playlist, artist, show — gets
  // a working play button from the one shared hook.
  const { playAlbum, playPlaylist, playArtist, playPodcast } = usePlayEntity();
  // HOVER MODE: hovering any card themes the WHOLE app from that card's
  // server-extracted cover colours; leaving restores the default. All theming
  // lives in Bloom — these thin handlers only feed the card's DTO colours to
  // Bloom's ambient store (consumed internally by the root provider; same wiring
  // as the home screen).
  const { setAmbient, clearAmbient } = useAmbientTheme();
  const handleHoverIn = useCallback(
    (colors: { primaryColor?: string; secondaryColor?: string }) => {
      if (colors.primaryColor) {
        setAmbient(colors.primaryColor, { secondary: colors.secondaryColor });
      }
    },
    [setAmbient],
  );
  const handleHoverOut = clearAmbient;
  // Seed the search box from a `?q=` deep link (e.g. tapping a #hashtag / @mention),
  // and optionally preselect a `?category=` tab (e.g. the podcasts home search entry).
  const { q, category } = useLocalSearchParams<{ q?: string; category?: string }>();
  const committed = typeof q === 'string' ? q : '';
  // Mobile can preview results as the user types. Only a submitted query
  // belongs in the shareable URL. A new deep link supersedes the draft.
  const [draft, setDraft] = useState<{ origin: string; text: string } | null>(null);
  const searchQuery = isMobile && draft?.origin === committed ? draft.text : committed;
  const initialCategory =
    typeof category === 'string' && (Object.values(SearchCategory) as string[]).includes(category)
      ? (category as SearchCategory)
      : SearchCategory.ALL;
  const [activeCategory, setActiveCategory] = useState<SearchCategory>(initialCategory);

  // Debounce search query
  const debouncedQuery = useDebouncedValue(searchQuery, 300);
  const hasQuery = debouncedQuery.trim().length > 0;

  // React Query hooks for explore data - only enabled when no search query
  // Each query loads independently for progressive rendering
  const {
    data: genresData,
    isLoading: genresLoading,
    error: genresError,
    refetch: refetchGenres,
  } = useQuery({
    queryKey: ['browse', 'genres'],
    queryFn: () => browseService.getGenres(),
    enabled: !hasQuery,
    staleTime: 1000 * 60 * 10, // 10 minutes
  });

  const {
    data: popularTracksData,
    isLoading: popularTracksLoading,
    error: popularTracksError,
    refetch: refetchPopularTracks,
  } = useQuery({
    queryKey: ['browse', 'popular', 'tracks'],
    queryFn: () => browseService.getPopularTracks({ limit: 6 }),
    enabled: !hasQuery,
    staleTime: 1000 * 60 * 10,
  });

  const {
    data: popularAlbumsData,
    isLoading: popularAlbumsLoading,
    error: popularAlbumsError,
    refetch: refetchPopularAlbums,
  } = useQuery({
    queryKey: ['browse', 'popular', 'albums'],
    queryFn: () => browseService.getPopularAlbums({ limit: 8 }),
    enabled: !hasQuery,
    staleTime: 1000 * 60 * 10,
  });

  const {
    data: popularArtistsData,
    isLoading: popularArtistsLoading,
    error: popularArtistsError,
    refetch: refetchPopularArtists,
  } = useQuery({
    queryKey: ['browse', 'popular', 'artists'],
    queryFn: () => browseService.getPopularArtists({ limit: 8 }),
    enabled: !hasQuery,
    staleTime: 1000 * 60 * 10,
  });

  const {
    data: madeForYouData,
    isLoading: madeForYouLoading,
    error: madeForYouError,
    refetch: refetchMadeForYou,
  } = useQuery({
    queryKey: ['browse', 'made-for-you'],
    queryFn: () => browseService.getMadeForYou({ limit: 8 }),
    enabled: !hasQuery,
    staleTime: 1000 * 60 * 10,
  });

  const {
    data: chartsData,
    isLoading: chartsLoading,
    error: chartsError,
    refetch: refetchCharts,
  } = useQuery({
    queryKey: ['browse', 'charts'],
    queryFn: () => browseService.getCharts({ limit: 10 }),
    enabled: !hasQuery,
    staleTime: 1000 * 60 * 10,
  });

  // Search query - only enabled when there's a search query.
  const {
    data: searchResults,
    isLoading: searchLoading,
    error: searchError,
    refetch: refetchSearch,
  } = useQuery({
    queryKey: ['search', debouncedQuery, activeCategory],
    queryFn: () =>
      searchService.search(debouncedQuery, {
        category: activeCategory,
        limit: 20,
        offset: 0,
      }),
    enabled: hasQuery,
    staleTime: 1000 * 60 * 5, // 5 minutes
  });

  // Memoize explore data
  const genres = useMemo(() => genresData?.genres || [], [genresData]);
  const popularTracks = useMemo(() => popularTracksData?.tracks || [], [popularTracksData]);
  const popularAlbums = useMemo(() => popularAlbumsData?.albums || [], [popularAlbumsData]);
  const popularArtists = useMemo(() => popularArtistsData?.artists || [], [popularArtistsData]);
  const madeForYouAlbums = useMemo(() => madeForYouData?.albums || [], [madeForYouData]);
  const madeForYouPlaylists = useMemo(() => madeForYouData?.playlists || [], [madeForYouData]);
  const chartsTracks = useMemo(() => chartsData?.tracks || [], [chartsData]);

  // Every explore section hides itself when a successful request came back
  // empty, and together they ARE the screen's body while there is no query — so
  // an empty catalogue leaves nothing under the search box. One page-level state
  // stands in for the whole view; a section still loading or still reporting a
  // failure is drawing something of its own, and pre-empts it.
  const exploreSettled =
    !genresLoading &&
    !madeForYouLoading &&
    !popularTracksLoading &&
    !popularAlbumsLoading &&
    !popularArtistsLoading &&
    !chartsLoading &&
    !genresError &&
    !madeForYouError &&
    !popularTracksError &&
    !popularAlbumsError &&
    !popularArtistsError &&
    !chartsError;
  const exploreIsEmpty =
    genres.length === 0 &&
    madeForYouAlbums.length === 0 &&
    madeForYouPlaylists.length === 0 &&
    popularTracks.length === 0 &&
    popularAlbums.length === 0 &&
    popularArtists.length === 0 &&
    chartsTracks.length === 0;

  // Memoized event handlers
  const playTrackFromList = useCallback(
    (
      track: Track,
      list: Track[],
      context: { type: 'search' | 'track'; id?: string; name?: string },
    ) => {
      const source = list.length > 0 ? list : [track];
      const index = Math.max(
        0,
        source.findIndex((item) => item.id === track.id),
      );
      playTrackList(source, index, context);
    },
    [playTrackList],
  );

  const handleGenrePlay = useCallback(
    async (genreName: string) => {
      const { tracks } = await browseService.getGenreTracks(genreName, { limit: 50 });
      if (tracks.length > 0) {
        playTrackList(tracks, 0, { type: 'search', id: genreName, name: genreName });
      }
    },
    [playTrackList],
  );

  const handleTrackRowPress = useCallback(
    (track: Track, list: Track[], contextName: string) => {
      if (track.albumId) {
        router.push(`/album/${track.albumId}`);
      } else {
        playTrackFromList(track, list, { type: 'search', name: contextName });
      }
    },
    [router, playTrackFromList],
  );

  const handleGenreClick = useCallback(
    (genreName: string) => {
      router.push({ pathname: '/genre/[name]', params: { name: genreName } });
    },
    [router],
  );

  const handleCategoryChange = useCallback((category: SearchCategory) => {
    setActiveCategory(category);
  }, []);

  const handleSearchSubmit = useCallback(() => {
    const query = searchQuery.trim();
    setDraft(null);
    router.replace({ pathname: '/search', params: query ? { q: query } : {} });
  }, [router, searchQuery]);

  const handleClearSearch = useCallback(() => {
    setDraft(null);
    router.replace('/search');
  }, [router]);

  const handleBrowse = useCallback(() => {
    router.push('/browse');
  }, [router]);

  const handleUserPress = useCallback(
    (user: SearchUser) => {
      router.push({ pathname: '/u/[username]', params: { username: user.username } });
    },
    [router],
  );

  // Memoized categories
  const categories: { value: SearchCategory; label: string }[] = useMemo(
    () => [
      { value: SearchCategory.ALL, label: t('common.all') },
      { value: SearchCategory.TRACKS, label: t('common.tracks') },
      { value: SearchCategory.ALBUMS, label: t('common.albums') },
      { value: SearchCategory.ARTISTS, label: t('common.artists') },
      { value: SearchCategory.PLAYLISTS, label: t('common.playlists') },
      { value: SearchCategory.PODCASTS, label: t('common.podcasts') },
      { value: SearchCategory.EPISODES, label: t('common.episodes') },
      { value: SearchCategory.PEOPLE, label: t('common.people') },
      { value: SearchCategory.USERS, label: t('common.users') },
    ],
    [t],
  );

  // Memoized computed values
  const showResults = useMemo(() => searchResults && hasQuery, [searchResults, hasQuery]);
  const hasResults = useMemo(
    () => searchResults && searchResults.counts.total > 0,
    [searchResults],
  );

  return (
    <>
      <SEO title={t('search.seo.title')} description={t('search.seo.description')} />
      <ScrollView
        style={[themed.surface, styles.container]}
        contentContainerStyle={[
          styles.contentContainer,
          !isMobile && styles.desktopContentContainer,
        ]}
        showsVerticalScrollIndicator={false}
      >
        {isMobile && (
          <View style={styles.header}>
            <View style={[themed.surface, styles.searchContainer]}>
              <Ionicons name="search" size={20} color={theme.colors.textSecondary} />
              <TextInput
                style={[themed.container2, styles.searchInput]}
                placeholder={t('search.placeholder')}
                placeholderTextColor={theme.colors.textSecondary}
                value={searchQuery}
                onChangeText={(text) => setDraft({ origin: committed, text })}
                onSubmitEditing={handleSearchSubmit}
                returnKeyType="search"
                autoFocus
              />
              {searchQuery.length > 0 && (
                <Pressable
                  onPress={handleClearSearch}
                  accessibilityRole="button"
                  accessibilityLabel={t('search.clear')}
                >
                  <Ionicons name="close-circle" size={18} color={theme.colors.textSecondary} />
                </Pressable>
              )}
              <View style={[themed.surface2, styles.searchActionSeparator]} />
              <Pressable
                onPress={handleBrowse}
                accessibilityRole="button"
                accessibilityLabel={t('search.browse')}
              >
                <Ionicons name="grid-outline" size={19} color={theme.colors.textSecondary} />
              </Pressable>
            </View>
          </View>
        )}

        {/* Category Tabs */}
        {searchQuery.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.categoryTabs}
            contentContainerStyle={styles.categoryTabsContent}
          >
            {categories.map((category) => (
              <Pressable
                key={category.value}
                onPress={() => handleCategoryChange(category.value)}
                style={[
                  activeCategory === category.value ? themed.activeCategoryTab : themed.categoryTab,
                  styles.categoryTab,
                ]}
              >
                <Text
                  style={[
                    styles.categoryTabText,
                    {
                      color:
                        activeCategory === category.value
                          ? theme.colors.primary
                          : theme.colors.text,
                    },
                  ]}
                >
                  {category.label}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        )}

        {/* Loading State - Only show when searching */}
        {searchLoading && hasQuery && (
          <View style={styles.results}>
            <View style={styles.searchSkeletonSection}>
              <Text style={[themed.container2, styles.searchSkeletonTitle]}>
                {t('common.tracks')}
              </Text>
              <View style={styles.trackList}>
                <TrackListSkeleton count={5} />
              </View>
            </View>
            <View style={styles.searchSkeletonSection}>
              <Text style={[themed.container2, styles.searchSkeletonTitle]}>
                {t('common.albums')}
              </Text>
              <MediaCardRowSkeleton count={5} />
            </View>
          </View>
        )}

        {/* Search failure — previously rendered nothing at all, so a failed
            search was indistinguishable from a query that found nothing. */}
        {hasQuery && !searchLoading && searchError && (
          <View style={styles.results}>
            <EmptyState
              icon={{ name: 'alert-circle-outline' }}
              error={{
                title: t('search.errors.title'),
                message: t('search.errors.message'),
                onRetry: async () => {
                  await refetchSearch();
                },
              }}
              containerStyle={styles.searchStateContainer}
            />
          </View>
        )}

        {/* Explore/Discovery View - No Query */}
        {searchQuery.length === 0 && (
          <View style={styles.exploreView}>
            {/* Browse All - Genre Cards */}
            <ExploreSection
              title={t('search.sections.browseAll')}
              isLoading={genresLoading}
              isEmpty={genres.length === 0}
              error={genresError}
              onRetry={refetchGenres}
              loadingSkeleton={<GenreGridSkeleton count={8} />}
            >
              <ResponsiveGrid minItemWidth={160} gap={12}>
                {genres.map((genre) => (
                  <View key={genre.name}>
                    <GenreCard
                      name={genre.name}
                      color={genre.color}
                      coverArt={genre.coverArt || undefined}
                      onPress={() => handleGenreClick(genre.name)}
                      onPlayPress={() => handleGenrePlay(genre.name)}
                    />
                  </View>
                ))}
              </ResponsiveGrid>
            </ExploreSection>

            {/* Made for You */}
            <ExploreSection
              title={t('common.madeForYou')}
              isLoading={madeForYouLoading}
              isEmpty={madeForYouAlbums.length === 0 && madeForYouPlaylists.length === 0}
              error={madeForYouError}
              onRetry={refetchMadeForYou}
            >
              <ResponsiveGrid minItemWidth={180} gap={8}>
                {madeForYouAlbums.map((album) => (
                  <View key={album.id}>
                    <MediaCard
                      title={album.title}
                      subtitle={album.artistName}
                      type="album"
                      imageUri={album.coverArt}
                      imageSizes={album.coverArtSizes}
                      primaryColor={album.primaryColor}
                      secondaryColor={album.secondaryColor}
                      onPress={() => router.push(`/album/${album.id}`)}
                      onPlayPress={() => playAlbum(album.id, album.title)}
                      onHoverIn={handleHoverIn}
                      onHoverOut={handleHoverOut}
                    />
                  </View>
                ))}
                {madeForYouPlaylists.map((playlist) => (
                  <View key={playlist.id}>
                    <MediaCard
                      title={playlist.name}
                      subtitle={`${t('common.playlist')} • ${t('common.songCount', { count: playlist.trackCount || 0 })}`}
                      type="playlist"
                      imageUri={playlist.coverArt}
                      imageSizes={playlist.coverArtSizes}
                      primaryColor={playlist.primaryColor}
                      secondaryColor={playlist.secondaryColor}
                      onPress={() =>
                        router.push({
                          pathname: '/playlist/[id]',
                          params: { id: playlist.id },
                        } satisfies Href)
                      }
                      onPlayPress={() => playPlaylist(playlist.id, playlist.name)}
                      onHoverIn={handleHoverIn}
                      onHoverOut={handleHoverOut}
                    />
                  </View>
                ))}
              </ResponsiveGrid>
            </ExploreSection>

            {/* Popular Tracks */}
            <ExploreSection
              title={t('common.popularTracks')}
              isLoading={popularTracksLoading}
              isEmpty={popularTracks.length === 0}
              error={popularTracksError}
              onRetry={refetchPopularTracks}
            >
              <ResponsiveGrid minItemWidth={180} gap={8}>
                {popularTracks.map((track) => (
                  <View key={track.id}>
                    <MediaCard
                      title={track.title}
                      subtitle={trackArtistsText(track, '')}
                      type="track"
                      imageUri={track.coverArt}
                      images={track.images}
                      imageSizes={track.coverArtSizes}
                      primaryColor={track.primaryColor}
                      secondaryColor={track.secondaryColor}
                      onPress={() => handleTrackRowPress(track, popularTracks, 'Popular Tracks')}
                      onPlayPress={() =>
                        playTrackFromList(track, popularTracks, {
                          type: 'search',
                          name: 'Popular Tracks',
                        })
                      }
                      onHoverIn={handleHoverIn}
                      onHoverOut={handleHoverOut}
                    />
                  </View>
                ))}
              </ResponsiveGrid>
            </ExploreSection>

            {/* Top Albums */}
            <ExploreSection
              title={t('search.sections.topAlbums')}
              isLoading={popularAlbumsLoading}
              isEmpty={popularAlbums.length === 0}
              error={popularAlbumsError}
              onRetry={refetchPopularAlbums}
            >
              <ResponsiveGrid minItemWidth={180} gap={8}>
                {popularAlbums.map((album) => (
                  <View key={album.id}>
                    <MediaCard
                      title={album.title}
                      subtitle={album.artistName}
                      type="album"
                      imageUri={album.coverArt}
                      imageSizes={album.coverArtSizes}
                      primaryColor={album.primaryColor}
                      secondaryColor={album.secondaryColor}
                      onPress={() => router.push(`/album/${album.id}`)}
                      onPlayPress={() => playAlbum(album.id, album.title)}
                      onHoverIn={handleHoverIn}
                      onHoverOut={handleHoverOut}
                    />
                  </View>
                ))}
              </ResponsiveGrid>
            </ExploreSection>

            {/* Top Artists */}
            <ExploreSection
              title={t('search.sections.topArtists')}
              isLoading={popularArtistsLoading}
              isEmpty={popularArtists.length === 0}
              error={popularArtistsError}
              onRetry={refetchPopularArtists}
            >
              <ResponsiveGrid minItemWidth={180} gap={8}>
                {popularArtists.map((artist) => (
                  <View key={artist.id}>
                    <MediaCard
                      title={artist.name}
                      subtitle={t('common.artist')}
                      type="artist"
                      shape="circle"
                      imageUri={artist.image}
                      images={artist.images}
                      imageSizes={artist.imageSizes}
                      primaryColor={artist.primaryColor}
                      secondaryColor={artist.secondaryColor}
                      onPress={() =>
                        router.push({
                          pathname: '/p/[id]',
                          params: { id: artist.id },
                        } satisfies Href)
                      }
                      onPlayPress={() => playArtist(artist.id, artist.name)}
                      onHoverIn={handleHoverIn}
                      onHoverOut={handleHoverOut}
                    />
                  </View>
                ))}
              </ResponsiveGrid>
            </ExploreSection>

            {/* Charts */}
            <ExploreSection
              title={t('search.sections.charts')}
              isLoading={chartsLoading}
              isEmpty={chartsTracks.length === 0}
              error={chartsError}
              onRetry={refetchCharts}
              loadingSkeleton={<TrackListSkeleton count={10} />}
            >
              <View style={styles.trackList}>
                {chartsTracks.map((track, index) => (
                  <TrackRow
                    key={track.id}
                    track={track}
                    index={index}
                    isCurrentTrack={currentTrack?.id === track.id}
                    isTrackPlaying={currentTrack?.id === track.id && isPlaying}
                    onPress={() => handleTrackRowPress(track, chartsTracks, 'Charts')}
                    onPlayPress={() =>
                      playTrackFromList(track, chartsTracks, { type: 'search', name: 'Charts' })
                    }
                  />
                ))}
              </View>
            </ExploreSection>

            {exploreSettled && exploreIsEmpty && (
              <EmptyState
                icon={{ name: 'musical-notes-outline' }}
                title={t('catalog.empty.title')}
                subtitle={t('catalog.empty.subtitle')}
                containerStyle={styles.searchStateContainer}
              />
            )}
          </View>
        )}

        {/* Results */}
        {!searchLoading && showResults && searchResults && (
          <View style={styles.results}>
            {/* Tracks Section */}
            {(activeCategory === SearchCategory.ALL || activeCategory === SearchCategory.TRACKS) &&
              searchResults.results.tracks &&
              searchResults.results.tracks.length > 0 && (
                <ExploreSection
                  title={t('search.resultCount', {
                    label: t('common.tracks'),
                    count: searchResults.counts.tracks,
                  })}
                  isLoading={false}
                  isEmpty={false}
                >
                  <View style={styles.trackList}>
                    {searchResults.results.tracks.map((track, index) => (
                      <TrackRow
                        key={track.id}
                        track={track}
                        index={index}
                        isCurrentTrack={currentTrack?.id === track.id}
                        isTrackPlaying={currentTrack?.id === track.id && isPlaying}
                        onPress={() =>
                          handleTrackRowPress(
                            track,
                            searchResults.results.tracks ?? [],
                            debouncedQuery,
                          )
                        }
                        onPlayPress={() =>
                          playTrackFromList(track, searchResults.results.tracks ?? [], {
                            type: 'search',
                            name: debouncedQuery,
                          })
                        }
                      />
                    ))}
                  </View>
                </ExploreSection>
              )}

            {/* Albums Section */}
            {(activeCategory === SearchCategory.ALL || activeCategory === SearchCategory.ALBUMS) &&
              searchResults.results.albums &&
              searchResults.results.albums.length > 0 && (
                <ExploreSection
                  title={t('search.resultCount', {
                    label: t('common.albums'),
                    count: searchResults.counts.albums,
                  })}
                  isLoading={false}
                  isEmpty={false}
                >
                  <ResponsiveGrid minItemWidth={180} gap={8}>
                    {searchResults.results.albums.map((album) => (
                      <View key={album.id}>
                        <MediaCard
                          title={album.title}
                          subtitle={album.artistName}
                          type="album"
                          imageUri={album.coverArt}
                          imageSizes={album.coverArtSizes}
                          primaryColor={album.primaryColor}
                          secondaryColor={album.secondaryColor}
                          onPress={() => router.push(`/album/${album.id}`)}
                          onPlayPress={() => playAlbum(album.id, album.title)}
                          onHoverIn={handleHoverIn}
                          onHoverOut={handleHoverOut}
                        />
                      </View>
                    ))}
                  </ResponsiveGrid>
                </ExploreSection>
              )}

            {/* Artists Section */}
            {(activeCategory === SearchCategory.ALL || activeCategory === SearchCategory.ARTISTS) &&
              searchResults.results.artists &&
              searchResults.results.artists.length > 0 && (
                <ExploreSection
                  title={t('search.resultCount', {
                    label: t('common.artists'),
                    count: searchResults.counts.artists,
                  })}
                  isLoading={false}
                  isEmpty={false}
                >
                  <ResponsiveGrid minItemWidth={180} gap={8}>
                    {searchResults.results.artists.map((artist) => (
                      <View key={artist.id}>
                        <MediaCard
                          title={artist.name}
                          subtitle={t('common.artist')}
                          type="artist"
                          shape="circle"
                          imageUri={artist.image}
                          images={artist.images}
                          imageSizes={artist.imageSizes}
                          primaryColor={artist.primaryColor}
                          secondaryColor={artist.secondaryColor}
                          onPress={() =>
                            router.push({
                              pathname: '/p/[id]',
                              params: { id: artist.id },
                            } satisfies Href)
                          }
                          onPlayPress={() => playArtist(artist.id, artist.name)}
                          onHoverIn={handleHoverIn}
                          onHoverOut={handleHoverOut}
                        />
                      </View>
                    ))}
                  </ResponsiveGrid>
                </ExploreSection>
              )}

            {/* Playlists Section */}
            {(activeCategory === SearchCategory.ALL ||
              activeCategory === SearchCategory.PLAYLISTS) &&
              searchResults.results.playlists &&
              searchResults.results.playlists.length > 0 && (
                <ExploreSection
                  title={t('search.resultCount', {
                    label: t('common.playlists'),
                    count: searchResults.counts.playlists,
                  })}
                  isLoading={false}
                  isEmpty={false}
                >
                  <ResponsiveGrid minItemWidth={180} gap={8}>
                    {searchResults.results.playlists.map((playlist) => (
                      <View key={playlist.id}>
                        <MediaCard
                          title={playlist.name}
                          subtitle={`${t('common.playlist')} • ${t('common.songCount', { count: playlist.trackCount || 0 })}`}
                          type="playlist"
                          imageUri={playlist.coverArt}
                          imageSizes={playlist.coverArtSizes}
                          primaryColor={playlist.primaryColor}
                          secondaryColor={playlist.secondaryColor}
                          onPress={() =>
                            router.push({
                              pathname: '/playlist/[id]',
                              params: { id: playlist.id },
                            } satisfies Href)
                          }
                          onPlayPress={() => playPlaylist(playlist.id, playlist.name)}
                          onHoverIn={handleHoverIn}
                          onHoverOut={handleHoverOut}
                        />
                      </View>
                    ))}
                  </ResponsiveGrid>
                </ExploreSection>
              )}

            {/* Podcasts Section */}
            {(activeCategory === SearchCategory.ALL ||
              activeCategory === SearchCategory.PODCASTS) &&
              searchResults.results.podcasts &&
              searchResults.results.podcasts.length > 0 && (
                <ExploreSection
                  title={t('search.resultCount', {
                    label: t('common.podcasts'),
                    count: searchResults.counts.podcasts,
                  })}
                  isLoading={false}
                  isEmpty={false}
                >
                  <ResponsiveGrid minItemWidth={180} gap={8}>
                    {searchResults.results.podcasts.map((podcast) => (
                      <View key={podcast.id}>
                        <MediaCard
                          title={podcast.title}
                          subtitle={podcast.author ?? t('common.podcast')}
                          type="podcast"
                          resolvedImageUri={resolvePodcastArtwork(podcast, 'card')}
                          primaryColor={podcast.primaryColor}
                          secondaryColor={podcast.secondaryColor}
                          onPress={() =>
                            router.push({
                              pathname: '/podcasts/[id]',
                              params: { id: podcast.id },
                            } satisfies Href)
                          }
                          onPlayPress={() => playPodcast(podcast.id, podcast.title)}
                          onHoverIn={handleHoverIn}
                          onHoverOut={handleHoverOut}
                        />
                      </View>
                    ))}
                  </ResponsiveGrid>
                </ExploreSection>
              )}

            {/* Background directory import runs server-side on every podcast search. */}
            {(activeCategory === SearchCategory.ALL ||
              activeCategory === SearchCategory.PODCASTS) &&
              searchResults.pendingPodcastImport && (
                <Text style={[themed.mutedText, styles.podcastImportHint]}>
                  {t('search.loadingMorePodcasts')}
                </Text>
              )}

            {/* Episodes Section */}
            {(activeCategory === SearchCategory.ALL ||
              activeCategory === SearchCategory.EPISODES) &&
              searchResults.results.episodes &&
              searchResults.results.episodes.length > 0 && (
                <ExploreSection
                  title={t('search.resultCount', {
                    label: t('common.episodes'),
                    count: searchResults.counts.episodes,
                  })}
                  isLoading={false}
                  isEmpty={false}
                >
                  <View style={styles.trackList}>
                    {searchResults.results.episodes.map((episode) => (
                      <EpisodeRow
                        key={episode.id}
                        episode={episode}
                        isCurrent={currentEpisode?.id === episode.id}
                        isPlaying={currentEpisode?.id === episode.id && isPlaying}
                        onPress={() =>
                          router.push({
                            pathname: '/episode/[id]',
                            params: { id: episode.id },
                          } satisfies Href)
                        }
                        onPlayPress={() => playEpisode(episode)}
                      />
                    ))}
                  </View>
                </ExploreSection>
              )}

            {/* People Section */}
            {(activeCategory === SearchCategory.ALL || activeCategory === SearchCategory.PEOPLE) &&
              searchResults.results.people &&
              searchResults.results.people.length > 0 && (
                <ExploreSection
                  title={t('search.resultCount', {
                    label: t('common.people'),
                    count: searchResults.counts.people,
                  })}
                  isLoading={false}
                  isEmpty={false}
                >
                  <View style={styles.userList}>
                    {searchResults.results.people.map((person) => {
                      const externalImg = resolveExternalImageUri(person.img);
                      const label = person.displayName || person.name;
                      const onPress = () => {
                        if (person.username) {
                          router.push({
                            pathname: '/u/[username]',
                            params: { username: person.username },
                          } satisfies Href);
                        } else if (person.linkedArtistId) {
                          router.push({
                            pathname: '/p/[id]',
                            params: { id: person.linkedArtistId },
                          } satisfies Href);
                        } else {
                          router.push({
                            pathname: '/p/[id]',
                            params: { id: person.personId },
                          } satisfies Href);
                        }
                      };
                      return (
                        <Pressable
                          key={person.personId}
                          onPress={onPress}
                          style={({ pressed }) => [
                            themed.userRow,
                            pressed && themed.surface3,
                            styles.userRow,
                          ]}
                        >
                          {person.oxyAvatar ? (
                            <Avatar
                              source={person.oxyAvatar}
                              variant="thumb"
                              size={48}
                              label={label}
                            />
                          ) : externalImg ? (
                            <Image
                              source={{ uri: externalImg }}
                              style={styles.personAvatar}
                              contentFit="cover"
                            />
                          ) : (
                            <View style={[themed.surface3, styles.personAvatarPlaceholder]}>
                              <Ionicons
                                name="person"
                                size={22}
                                color={theme.colors.textSecondary}
                              />
                            </View>
                          )}
                          <View style={styles.userInfo}>
                            <Text style={[themed.container2, styles.userName]} numberOfLines={1}>
                              {label}
                            </Text>
                            {typeof person.appearsInCount === 'number' &&
                              person.appearsInCount > 0 && (
                                <Text
                                  style={[themed.mutedText, styles.userHandle]}
                                  numberOfLines={1}
                                >
                                  {person.appearsInCount}{' '}
                                  {person.appearsInCount === 1 ? 'appearance' : 'appearances'}
                                </Text>
                              )}
                          </View>
                          <Ionicons
                            name="chevron-forward"
                            size={18}
                            color={theme.colors.textSecondary}
                          />
                        </Pressable>
                      );
                    })}
                  </View>
                </ExploreSection>
              )}

            {(activeCategory === SearchCategory.ALL || activeCategory === SearchCategory.USERS) &&
              searchResults.results.users &&
              searchResults.results.users.length > 0 && (
                <ExploreSection
                  title={t('search.resultCount', {
                    label: t('common.users'),
                    count: searchResults.counts.users,
                  })}
                  isLoading={false}
                  isEmpty={false}
                >
                  <View style={styles.userList}>
                    {searchResults.results.users.map((user) => {
                      const followers =
                        typeof user.followers === 'number'
                          ? t('common.followerCount', { count: user.followers })
                          : t('search.userFallback');

                      return (
                        <Pressable
                          key={user.id}
                          onPress={() => handleUserPress(user)}
                          style={({ pressed }) => [
                            themed.userRow,
                            pressed && themed.surface3,
                            styles.userRow,
                          ]}
                        >
                          <Avatar
                            source={user.avatar ?? undefined}
                            variant="thumb"
                            size={48}
                            verified={user.verified}
                            label={user.displayName}
                          />
                          <View style={styles.userInfo}>
                            <Text style={[themed.container2, styles.userName]} numberOfLines={1}>
                              {user.displayName}
                            </Text>
                            <Text style={[themed.mutedText, styles.userHandle]} numberOfLines={1}>
                              @{user.username} • {followers}
                            </Text>
                            {user.bio && (
                              <Text style={[themed.mutedText, styles.userBio]} numberOfLines={2}>
                                {user.bio}
                              </Text>
                            )}
                          </View>
                          <Ionicons
                            name="chevron-forward"
                            size={18}
                            color={theme.colors.textSecondary}
                          />
                        </Pressable>
                      );
                    })}
                  </View>
                </ExploreSection>
              )}

            {/* No Results — a search the user typed always gets an answer, even
                when the answer is nothing; silence here would read as a broken
                search box rather than an empty catalogue. */}
            {!hasResults && (
              <View style={styles.noResultsContainer}>
                <Text style={[themed.mutedText, styles.noResultsText]}>
                  {t('search.noResults', { query: debouncedQuery })}
                </Text>
              </View>
            )}
          </View>
        )}
      </ScrollView>
    </>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  contentContainer: {
    paddingBottom: 100, // Space for bottom player bar
  },
  desktopContentContainer: {
    paddingTop: 18,
  },
  header: {
    padding: 18,
    paddingBottom: 12,
  },
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 24,
    minHeight: 44,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    padding: 0,
  },
  searchActionSeparator: {
    width: 1,
    height: 22,
  },
  categoryTabs: {
    maxHeight: 50,
    marginBottom: 12,
  },
  categoryTabsContent: {
    paddingHorizontal: 18,
    gap: 8,
  },
  categoryTab: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1,
    height: 32,
    justifyContent: 'center',
    alignItems: 'center',
  },
  categoryTabText: {
    fontSize: 14,
    fontWeight: '600',
  },
  // Skeleton section styling mirrors ExploreSection's section/title spacing.
  searchSkeletonSection: {
    marginBottom: 32,
  },
  searchSkeletonTitle: {
    fontSize: 22,
    fontWeight: 'bold',
    marginBottom: 16,
  },
  exploreView: {
    paddingHorizontal: 18,
  },
  results: {
    paddingHorizontal: 18,
  },
  trackList: {
    gap: 4,
  },
  userList: {
    gap: 8,
  },
  userRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    minHeight: 74,
  },
  personAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
  },
  personAvatarPlaceholder: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  userInfo: {
    flex: 1,
    minWidth: 0,
  },
  userName: {
    fontSize: 15,
    fontWeight: '700',
  },
  userHandle: {
    fontSize: 13,
    marginTop: 2,
  },
  userBio: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 4,
  },
  // EmptyState defaults to a full-height block painted with the app background;
  // in this scroll view it must size to its content and let the screen show through.
  searchStateContainer: {
    ...INLINE_EMPTY_STATE,
    paddingVertical: 48,
    backgroundColor: 'transparent',
  },
  noResultsContainer: {
    padding: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noResultsText: {
    fontSize: 16,
    textAlign: 'center',
  },
  podcastImportHint: {
    fontSize: 13,
    fontStyle: 'italic',
    marginTop: 8,
    marginBottom: 8,
  },
});

export default SearchScreen;

const useThemedStyles = createTokenStyles((t) => ({
  surface: { backgroundColor: t.surface },
  container2: { color: t.foreground },
  surface2: { backgroundColor: t.border },
  mutedText: { color: t.mutedForeground },
  surface3: { backgroundColor: t.popover },
  activeCategoryTab: { borderColor: t.primary, backgroundColor: tokenAlpha(t.primary, 0.1) },
  categoryTab: { borderColor: 'transparent' },
  userRow: { borderColor: t.border, backgroundColor: t.surface },
}));

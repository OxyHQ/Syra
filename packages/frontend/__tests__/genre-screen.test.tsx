import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import GenreScreen from '@/app/genre/[name]';

const mockGetGenreTracks = jest.fn();
const mockStartRadio = jest.fn();
let mockQueryOptions: {
  queryKey: unknown[];
  enabled: boolean;
  queryFn: (context: { pageParam: number }) => unknown;
  getNextPageParam: (lastPage: { hasMore: boolean }, allPages: unknown[]) => number | undefined;
};
let mockQueryState: Record<string, unknown> = {};

jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('../../../node_modules/@oxy.so/bloom/lib/commonjs/theme/color-tokens.js'),
  useTheme: () => ({ colors: { primaryForeground: '#fff' } }),
}));
jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({ name: 'Hip Hop' }) }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('@tanstack/react-query', () => ({
  useInfiniteQuery: (options: typeof mockQueryOptions) => {
    mockQueryOptions = options;
    return mockQueryState;
  },
}));
jest.mock('@/services/browseService', () => ({
  browseService: { getGenreTracks: (...args: unknown[]) => mockGetGenreTracks(...args) },
}));
jest.mock('@/components/SEO', () => () => null);
jest.mock('@/components/TrackRow', () => ({ TrackRow: () => null }));
jest.mock('@/components/skeletons', () => ({ TrackListSkeleton: () => null }));
jest.mock('@/components/common/EmptyState', () => ({
  EmptyState: () => null,
  INLINE_EMPTY_STATE: {},
}));
jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('@/stores/playerStore', () => ({
  usePlayerStore: () => ({
    playTrackList: jest.fn(),
    startRadio: mockStartRadio,
    currentTrack: null,
    isPlaying: false,
  }),
}));

describe('genre screen', () => {
  let screen: ReactTestRenderer | undefined;
  afterEach(() => {
    act(() => screen?.unmount());
    screen = undefined;
    jest.clearAllMocks();
    mockQueryState = {};
  });

  function render(): ReactTestRenderer {
    act(() => {
      screen = TestRenderer.create(<GenreScreen />);
    });
    if (!screen) throw new Error('Genre screen did not render');
    return screen;
  }

  it('reads the genre filter (not a text search) a page at a time', () => {
    mockQueryState = { isLoading: true };
    render();

    expect(mockQueryOptions.queryKey).toEqual(['browse', 'genre', 'Hip Hop', 'tracks']);
    expect(mockQueryOptions.enabled).toBe(true);

    mockQueryOptions.queryFn({ pageParam: 100 });
    expect(mockGetGenreTracks).toHaveBeenCalledWith('Hip Hop', { limit: 50, offset: 100 });

    expect(mockQueryOptions.getNextPageParam({ hasMore: true }, [{}, {}])).toBe(100);
    expect(mockQueryOptions.getNextPageParam({ hasMore: false }, [{}])).toBeUndefined();
  });

  it('plays the genre as a station from the Play button', () => {
    mockQueryState = {
      isLoading: false,
      isError: false,
      data: { pages: [{ tracks: [{ id: 't1' }], hasMore: false }] },
    };
    const rendered = render();

    const play = rendered.root.findAllByProps({ accessibilityRole: 'button' })[0];
    if (!play) throw new Error('Play button did not render');
    act(() => play.props.onPress());

    expect(mockStartRadio).toHaveBeenCalledWith({ seedType: 'genre', seedId: 'Hip Hop' });
  });
});

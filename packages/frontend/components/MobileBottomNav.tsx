import React from 'react';
import { StyleSheet, Text, Pressable, View, Platform } from 'react-native';
import { useRouter, usePathname } from 'expo-router';
import { useTranslation } from 'react-i18next';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { createTokenStyles, useTheme } from '@oxy.so/bloom/theme';
import { MOBILE_BOTTOM_NAV_HEIGHT } from '@/constants/layout';

type MaterialCommunityIconName = keyof typeof MaterialCommunityIcons.glyphMap;

/**
 * Mobile Bottom Navigation Bar
 * Spotify-like bottom navigation with Home, Search, and Your Library tabs.
 *
 * It sits IN the page's column, below the content, rather than floating over it:
 * a bar laid over the scroller hid the last 68px of every screen (the home
 * carousels ran underneath it). It is opaque for the same reason — a gradient
 * fading in from transparent put the labels over whatever was scrolling behind.
 */
export const MobileBottomNav: React.FC = () => {
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const themed = useThemedStyles();
  const theme = useTheme();
  const { t } = useTranslation();

  const tabs: {
    label: string;
    icon: MaterialCommunityIconName;
    iconOutline: MaterialCommunityIconName;
    route: '/' | '/search' | '/live' | '/podcasts' | '/library';
  }[] = [
    { label: t('common.home'), icon: 'home', iconOutline: 'home-outline', route: '/' },
    { label: t('common.search'), icon: 'magnify', iconOutline: 'magnify', route: '/search' },
    { label: t('topbar.live'), icon: 'access-point', iconOutline: 'access-point', route: '/live' },
    {
      label: t('common.podcasts'),
      icon: 'podcast',
      iconOutline: 'podcast',
      route: '/podcasts',
    },
    {
      label: t('library.title'),
      icon: 'book-music',
      iconOutline: 'book-music-outline',
      route: '/library',
    },
  ];

  const isActive = (route: string) => {
    if (route === '/') {
      return pathname === '/';
    }
    return pathname.startsWith(route);
  };

  return (
    <View
      accessibilityRole="tablist"
      style={[
        themed.bar,
        styles.container,
        { height: MOBILE_BOTTOM_NAV_HEIGHT + (Platform.OS === 'web' ? 0 : insets.bottom) },
        { paddingBottom: Platform.OS === 'web' ? 8 : 8 + insets.bottom },
      ]}
    >
      {tabs.map((tab) => {
        const active = isActive(tab.route);
        return (
          <Pressable
            key={tab.route}
            onPress={() => router.push(tab.route)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={tab.label}
            style={styles.tab}
          >
            <MaterialCommunityIcons
              name={active ? tab.icon : tab.iconOutline}
              size={24}
              color={active ? theme.colors.text : theme.colors.textSecondary}
            />
            {/* Two lines, not one: the labels are translated, and a long one
                ("Your Library", its German or Russian form) wraps instead of
                being clipped at the tab's edge. */}
            <Text
              numberOfLines={2}
              style={[
                styles.tabLabel,
                { color: active ? theme.colors.text : theme.colors.textSecondary },
              ]}
            >
              {tab.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderTopWidth: StyleSheet.hairlineWidth,
    zIndex: 1000,
  },
  tab: {
    // `minWidth: 0` lets five tabs share 360px however long a label is.
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 2,
    paddingVertical: 6,
    gap: 2,
  },
  tabLabel: {
    fontSize: 11,
    lineHeight: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
});

const useThemedStyles = createTokenStyles((t) => ({
  bar: { backgroundColor: t.background, borderTopColor: t.border },
}));

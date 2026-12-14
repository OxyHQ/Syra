import type React from 'react';
import { lazy, Suspense } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { Link } from 'expo-router';
import { createTokenStyles } from '@oxy.so/bloom/theme';
import { useOxy } from '@oxy.so/services/ui/client';
import { FOOTER_LINKS, MAKER } from '@/seo/site';
import { createScopedLogger } from '@/utils/logger';

const logger = createScopedLogger('HomeAbout');

// Below the fold and only for signed-out visitors, so it stays out of the first
// load. A chunk that fails to arrive costs this block, not the home screen.
const HomeAboutText = lazy(() =>
  import('@/components/HomeAboutText').catch((error: unknown) => {
    logger.warn('Could not load the home description', { error });
    return { default: () => null };
  }),
);

/** The web home's description of Syra, for a visitor who is not signed in. */
export const HomeAbout: React.FC = () => {
  const { isAuthenticated } = useOxy();

  if (Platform.OS !== 'web' || isAuthenticated) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <HomeAboutText />
    </Suspense>
  );
};

/** Who makes Syra, the legal pages and the code. Web only. */
export const HomeFooterLinks: React.FC = () => {
  const themed = useThemedStyles();

  if (Platform.OS !== 'web') {
    return null;
  }

  return (
    <View style={styles.links}>
      <Text style={[themed.mutedText, styles.link]}>
        {MAKER.prefix}
        <Link href={MAKER.href} style={styles.underline}>
          {MAKER.name}
        </Link>
        .
      </Text>
      {FOOTER_LINKS.map(({ href, label }) => (
        <Link key={href} href={href} style={[themed.mutedText, styles.link]}>
          {label}
        </Link>
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  links: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 12,
    columnGap: 16,
    rowGap: 8,
  },
  link: {
    fontSize: 13,
  },
  underline: {
    textDecorationLine: 'underline',
  },
});

const useThemedStyles = createTokenStyles((t) => ({
  mutedText: { color: t.mutedForeground },
}));

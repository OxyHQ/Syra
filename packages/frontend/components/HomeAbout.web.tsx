import type { PropsWithChildren } from 'react';
import { useRouter, type Href } from 'expo-router';
import { useTheme } from '@oxy.so/bloom/theme';
import { useOxy } from '@oxy.so/services/ui/client';
import { HomeDetails, HomeFooter, HomeIntro } from '@/seo/HomeLanding';

/** The served page's column, in the app's own colours. */
const Column = ({ children }: PropsWithChildren) => {
  const { colors } = useTheme();
  return <div style={{ color: colors.text, maxWidth: 640, lineHeight: 1.5 }}>{children}</div>;
};

/** Bottom of the home screen, for a visitor who is not signed in. */
export const HomeAboutDetails = () => {
  const { isAuthenticated } = useOxy();
  const router = useRouter();
  if (isAuthenticated) return null;
  return (
    <Column>
      <HomeIntro />
      <HomeDetails onNavigate={(path) => router.push(path as Href)} />
    </Column>
  );
};

/** Who makes Syra, the legal pages and the code, for everyone. */
export const HomeFooterLinks = () => (
  <Column>
    <HomeFooter />
  </Column>
);

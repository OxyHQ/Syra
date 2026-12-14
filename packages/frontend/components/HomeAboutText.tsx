import type React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { createTokenStyles } from '@oxy.so/bloom/theme';
import { HOME_ABOUT, HOME_HEADING } from '@/seo/home';

/**
 * What `seo/worker.ts` serves as the home page before the app renders, drawn by
 * the app, so what a person and a crawler read is the same page. In English,
 * like the served HTML.
 */
const HomeAboutText: React.FC = () => {
  const themed = useThemedStyles();

  return (
    <View style={styles.about}>
      <Text role="heading" aria-level={1} style={[themed.text, styles.heading]}>
        {HOME_HEADING}
      </Text>
      {HOME_ABOUT.map(({ heading, paragraphs }) => (
        <View key={heading} style={styles.section}>
          <Text role="heading" aria-level={2} style={[themed.text, styles.question]}>
            {heading}
          </Text>
          {paragraphs.map((paragraph) => (
            <Text key={paragraph} style={[themed.mutedText, styles.paragraph]}>
              {paragraph}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
};

export default HomeAboutText;

const styles = StyleSheet.create({
  about: {
    maxWidth: 640,
    paddingTop: 16,
    paddingBottom: 24,
  },
  heading: {
    fontSize: 28,
    fontWeight: '700',
  },
  section: {
    marginTop: 24,
  },
  question: {
    fontSize: 18,
    fontWeight: '700',
  },
  paragraph: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 21,
  },
});

const useThemedStyles = createTokenStyles((t) => ({
  text: { color: t.foreground },
  mutedText: { color: t.mutedForeground },
}));

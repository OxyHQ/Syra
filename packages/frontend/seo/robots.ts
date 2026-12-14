/** syra.fm's `robots.txt`, written into the web export by `scripts/write-web-seo.mjs`. */
import { CRAWLER_POLICY } from '@syra/shared-types/crawler-policy';
import { SITE_ORIGIN } from './site';

export const renderRobots = () => `${CRAWLER_POLICY}
# Crawlers that collect training data. Search engines and the fetches a person
# asks an assistant for stay allowed above.
User-agent: GPTBot
User-agent: ClaudeBot
User-agent: CCBot
User-agent: Applebot-Extended
User-agent: Bytespider
User-agent: meta-externalagent
Disallow: /

Sitemap: ${SITE_ORIGIN}/sitemap.xml
`;

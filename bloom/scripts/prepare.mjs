import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HOME_ABOUT, HOME_HEADING } from '../../packages/frontend/seo/home';
import { FOOTER_LINKS, HOME_LINKS, MAKER } from '../../packages/frontend/seo/site';

// The crawler and the client should read the same introduction and legal links.
// Generate only that view. Importing the SEO tables would pull in a whole locale.
const text = (value) => `Text(${JSON.stringify(value)})`;
const link = ({ label, href }) => `${text(label)}.link(${JSON.stringify(href)})`;
const view = [
  'import OxyHost',
  '',
  'struct HomeAbout: View {',
  '  var body: some View {',
  '    VStack(alignment: .leading, spacing: .md) {',
  '      if !syra.account.isSignedIn {',
  `        ${text(HOME_HEADING)}.font(.title1)`,
  ...HOME_ABOUT.flatMap(({ heading, paragraphs }) => [
    `        ${text(heading)}.font(.title2)`,
    ...paragraphs.map((value) => `        ${text(value)}`),
  ]),
  ...HOME_LINKS.map((entry) => `        ${link(entry)}`),
  '      }',
  `      ${link({ label: MAKER.prefix + MAKER.name, href: MAKER.href })}`,
  ...FOOTER_LINKS.map((entry) => `      ${link(entry)}`),
  '    }',
  '    .frame(width: .full)',
  '  }',
  '}',
  '',
].join('\n');
writeFileSync(resolve(import.meta.dir, '../listener/HomeAbout.bloom'), view);

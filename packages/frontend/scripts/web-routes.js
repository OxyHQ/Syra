import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { PAGES } from '../seo/pages';

function matcher(part) {
  if (/^\[\.\.\.\w+\]$/.test(part)) return '[^/]+(?:/[^/]+)*';
  if (/^\[\w+\]$/.test(part)) return '[^/]+';
  if (!/^[\w-]+$/.test(part)) throw new Error(`Unsupported Bloom route segment ${part}`);
  return part;
}

export function readWebRoutes() {
  const root = resolve(import.meta.dirname, '../../../bloom/listener/app');
  const patterns = readdirSync(root, { recursive: true })
    .map(String)
    .filter(
      (file) =>
        file.endsWith('.bloom') &&
        !file.endsWith('_layout.bloom') &&
        !file.endsWith('+not-found.bloom'),
    )
    .map((file) => `/${file.replaceAll('\\', '/').slice(0, -6)}`.replace(/\/index$/, '') || '/')
    .sort();
  if (JSON.stringify(patterns) !== JSON.stringify(Object.keys(PAGES).sort()))
    throw new Error('Bloom routes do not match the SEO catalog');
  return patterns.map((pattern) => ({
    pattern,
    regex: pattern === '/' ? '^/$' : `^/${pattern.slice(1).split('/').map(matcher).join('/')}/?$`,
  }));
}

// Validate both the editorial catalogs and the exact generated labels Bloom ships.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const LOCALES = readdirSync(join(ROOT, 'locales'))
  .filter((entry) => entry.endsWith('.json'))
  .map((entry) => entry.slice(0, -'.json'.length))
  .sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : a.localeCompare(b)));

function flatten(object, prefix = '') {
  const flat = {};
  for (const [key, value] of Object.entries(object)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      Object.assign(flat, flatten(value, path));
    } else {
      flat[path] = value;
    }
  }
  return flat;
}

function loadLocale(code) {
  return flatten(JSON.parse(readFileSync(join(ROOT, 'locales', `${code}.json`), 'utf8')));
}

const catalogues = Object.fromEntries(LOCALES.map((code) => [code, loadLocale(code)]));
const english = catalogues.en;
const unresolved = [];
const base = join(ROOT, '../../bloom');
for (const app of ['listener', 'studio']) {
  const used = new Set();
  for (const dir of [join(base, app), join(base, 'shared/lib')]) {
    for (const file of readdirSync(dir, { recursive: true })) {
      if (!file.endsWith('.bloom') || file.startsWith('.bloom') || file.endsWith('.test.bloom'))
        continue;
      const source = readFileSync(join(dir, file), 'utf8');
      for (const match of source.matchAll(/localized:\s*"syra\.([\w.]+)"(,\s*count:\s*1\b)?/g))
        used.add(match[2] ? `${match[1]}_one` : match[1]);
    }
  }
  if (!used.size) throw new Error(`Empty Bloom locale scan for ${app}`);
  for (const code of LOCALES) {
    const file = join(base, app, 'locales', `${code.split('-')[0]}.json`);
    const entries = flatten(JSON.parse(readFileSync(file, 'utf8')).syra);
    for (const key of used) {
      if (!(key in entries)) unresolved.push({ file, key });
    }
    for (const [key, label] of Object.entries(entries)) {
      const expected = catalogues[code][key]?.replace(/\{\{(\w+)\}\}/g, '{$1}');
      if (label !== expected) throw new Error(`Stale Bloom translation ${file} ${key}`);
    }
  }
}
const drift = [];
for (const code of LOCALES) {
  if (code === 'en') continue;
  const keys = new Set(Object.keys(catalogues[code]));
  const missing = Object.keys(english).filter((key) => !keys.has(key));
  const extra = Object.keys(catalogues[code]).filter((key) => !(key in english));
  if (missing.length || extra.length) drift.push({ code, missing, extra });
}

let failed = false;

if (unresolved.length) {
  failed = true;
  console.error(`\ni18n: ${unresolved.length} key(s) do not resolve against the client catalogs`);
  console.error('These render as raw dotted identifiers in every language.\n');
  for (const { file, key } of unresolved) {
    console.error(`  ${file}  ${key}`);
  }
}

if (drift.length) {
  failed = true;
  console.error('\ni18n: locale files are out of lockstep with en.json\n');
  for (const { code, missing, extra } of drift) {
    if (missing.length) {
      console.error(`  ${code}.json is missing ${missing.length} key(s) present in en.json:`);
      for (const key of missing) console.error(`    - ${key}`);
    }
    if (extra.length) {
      console.error(`  ${code}.json has ${extra.length} key(s) that en.json does not:`);
      for (const key of extra) console.error(`    + ${key}`);
    }
  }
}

if (failed) {
  console.error('');
  process.exit(1);
}

const total = Object.keys(english).length;
console.log(
  `Verified ${total} keys, ${LOCALES.join('/')} in lockstep, every referenced key resolves`,
);

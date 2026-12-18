import { deepStrictEqual } from 'node:assert';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const readJSON = (path) => JSON.parse(readFileSync(path, 'utf8'));
const { frontendWeb: limits } = readJSON(
  resolve(import.meta.dir, '../../performance-budgets.json'),
);
const english = readJSON(
  resolve(
    import.meta.dir,
    '../toolchain/node_modules/@oxy.so/services/Resources/Localizable/en.json',
  ),
);
const catalog = JSON.stringify(english);

// Bloom folds the English Oxy account catalog into every language on the web.
// Register it once via the public localization API before creating OxyAccount.
// Native clients ship their own fallback. Leave their catalogs alone.
export function prepareFallback() {
  writeFileSync(
    resolve(import.meta.dir, '../shared/lib/SyraKit/English.web.bloom'),
    [
      'func registerAccountEnglish() {',
      `  if let strings = try? JSON.parse(${JSON.stringify(catalog)}) {`,
      '    registerLocalizations("en",strings)',
      '  }',
      '}',
      '',
    ].join('\n'),
  );
}

// Only compact lazy parts, never the startup catalogs. Require a byte-for-byte
// equivalent value in both Oxy's fallback and Bloom's matching English part.
function compact(path, englishPath) {
  const before = readJSON(path);
  const base = readJSON(englishPath);
  const kept = {};
  const inherited = {};
  for (const [key, value] of Object.entries(before)) {
    if (typeof value === 'string' && value === english[key] && value === base[key]) {
      inherited[key] = english[key];
    } else kept[key] = value;
  }
  deepStrictEqual({ ...inherited, ...kept }, before);
  const result = Buffer.from(JSON.stringify(kept));
  writeFileSync(path, result);
  return result;
}

export function checkWebBudget(name, dir) {
  // Charge every browser chunk, including lazy imports, to initial JS. Count
  // the embedded English copy again against the translation limits.
  const measures = {
    initialJavaScriptBytes: 0,
    initialJavaScriptGzipBytes: 0,
    translationBytes: Buffer.byteLength(catalog),
    translationGzipBytes: gzipSync(catalog).length,
    nonJavaScriptBytes: 0,
    fontBytes: 0,
  };
  for (const file of readdirSync(dir, { recursive: true })) {
    if (file === '_worker.js') continue;
    const path = join(dir, file);
    if (!statSync(path).isFile()) continue;
    const part = /^locales\/([^/]+)\/([^/]+)\/([^/]+\.json)$/.exec(file);
    const bytes =
      part && part[2] !== 'en'
        ? compact(path, join(dir, 'locales', part[1], 'en', part[3]))
        : readFileSync(path);
    if (file.startsWith('locales/') && file.endsWith('.json')) {
      measures.translationBytes += bytes.length;
      measures.translationGzipBytes += gzipSync(bytes).length;
    } else if (file.endsWith('.js')) {
      measures.initialJavaScriptBytes += bytes.length;
      measures.initialJavaScriptGzipBytes += gzipSync(bytes).length;
    } else {
      measures.nonJavaScriptBytes += bytes.length;
      if (/\.(?:ttf|otf|woff2?)$/.test(file)) measures.fontBytes += bytes.length;
    }
  }
  console.log(name, measures);
  for (const [key, value] of Object.entries(measures)) {
    if (!Number.isFinite(limits[key]) || value > limits[key])
      throw new Error(`${name} ${key} exceeds ${limits[key]}`);
  }
}

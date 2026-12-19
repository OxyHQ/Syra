import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const compiler = resolve(root, 'toolchain/node_modules/.bin/bloom');
function run(project, ...args) {
  const result = Bun.spawnSync([compiler, ...args], {
    cwd: resolve(root, project),
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (!result.success) process.exit(result.exitCode || 1);
}

const target = process.argv[2];
if (target === 'check') {
  for (const app of ['shared', 'listener', 'studio']) run(app, 'check');
} else if (target === 'test') {
  run('shared', 'test');
} else if (target === 'web' || target === 'android') {
  for (const app of ['listener', 'studio']) {
    run(app, 'build', target, target === 'web' ? '--release' : '--generate');
  }
  if (target === 'web') await import('./web.mjs');
} else {
  throw new Error('Choose test, web or android');
}

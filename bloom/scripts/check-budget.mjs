import { resolve } from 'node:path';
import { checkWebBudget } from './budget.mjs';
for (const name of ['listener', 'studio'])
  checkWebBudget(name, resolve(import.meta.dir, '..', name, '.bloom/dist/web'));

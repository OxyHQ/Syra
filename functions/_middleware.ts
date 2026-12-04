interface PagesContext {
  next: () => Promise<Response>;
}

// Both Pages deployments run from the repository root, but only the studio runs
// this middleware: the listener's export ships its own `_worker.js`
// (packages/frontend/seo/worker.ts), and Pages then ignores `functions/`.
// It is a pure pass-through: the asset or navigation response, and any failure,
// reach the visitor exactly as Pages produced them.
export function onRequest(context: PagesContext): Promise<Response> {
  return context.next();
}

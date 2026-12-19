// Retire the old app-shell worker without touching storage or user sessions.
// No fetch handler. All navigations now go through the Pages deployment.
self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', (event) => {
  event.waitUntil(self.registration.unregister());
});

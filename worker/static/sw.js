// Latch service worker — skeleton
// Will be replaced by bundled sw-src.js in Task 10

self.addEventListener('install', function() {
  self.skipWaiting();
});

self.addEventListener('activate', function(event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', function(event) {
  var url = new URL(event.request.url);
  if (!url.pathname.startsWith('/ipfs/')) return;

  event.respondWith(
    new Response('Service worker: IPFS fetch not yet implemented for ' + url.pathname, {
      status: 501,
      headers: { 'Content-Type': 'text/plain' },
    })
  );
});

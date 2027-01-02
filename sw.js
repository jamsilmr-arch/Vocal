// Vocal 서비스워커 v11 — 캐시 버전은 표시 버전(v11)과 같은 번호로 유지한다.
var CACHE_NAME = 'jhp-vocal-v11';
var ASSETS = ['.','index.html','styles.css?v=11','core.js?v=11','app.js?v=11','manifest.webmanifest?v=11','icon.svg?v=11'];
self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE_NAME).then(function (c) { return Promise.allSettled(ASSETS.map(function (a) { return c.add(a); })); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.map(function (k) { return k === CACHE_NAME ? null : caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;
  var url = new URL(event.request.url);
  // version.json은 업데이트 확인용이라 캐시에 걸리지 않게 항상 네트워크에서 받는다.
  if (url.pathname.endsWith('/version.json') || url.pathname === '/version.json') {
    event.respondWith(fetch(event.request));
    return;
  }
  if (url.origin !== self.location.origin) return;
  event.respondWith(caches.match(event.request).then(function (cached) {
    var network = fetch(event.request).then(function (res) {
      if (res && res.ok) { var copy = res.clone(); caches.open(CACHE_NAME).then(function (c) { c.put(event.request, copy); }); }
      return res;
    }).catch(function () { return cached; });
    return cached || network;
  }));
});

// scripts/postbuild.mjs derives these values from the public production output.
const BUILD_ID = '__BUILD_ID__';
const BUILD_ASSETS = /* BUILD_ASSETS */ [];
const ROOT = new URL(self.registration.scope);
const CACHE_PREFIX = `protocol-workbench-${encodeURIComponent(ROOT.pathname)}-`;
const CACHE = `${CACHE_PREFIX}${BUILD_ID}`;
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.svg',
  './oidc-field-cheat-sheet.pdf',
  ...BUILD_ASSETS,
];
const SHELL_URLS = new Set(SHELL.map((path) => new URL(path, ROOT).href));
const INDEX = new URL('./index.html', ROOT).href;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      // The shell contains public static files only. Never use ambient account
      // cookies, authorization headers or a redirected response to populate it.
      const entries = await Promise.all(
        [...SHELL_URLS].map(async (url) => {
          const response = await fetch(url, {
            credentials: 'omit',
            redirect: 'error',
            cache: 'reload',
          });
          const cacheControl = response.headers.get('cache-control') || '';
          const vary = response.headers.get('vary') || '';
          if (
            !response.ok ||
            /(?:^|,)\s*(?:private|no-store)\b/i.test(cacheControl) ||
            /(?:^|,)\s*(?:cookie|authorization)\s*(?:,|$)/i.test(vary)
          ) {
            throw new Error('Public offline shell unavailable');
          }
          return [url, response];
        }),
      );
      const cache = await caches.open(CACHE);
      await Promise.all(entries.map(([url, response]) => cache.put(url, response)));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                key === 'protocol-workbench-v3' || (key.startsWith(CACHE_PREFIX) && key !== CACHE),
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  // Do not intercept or cache any arbitrary same-origin requests (including
  // query strings, callbacks or APIs), credential-bearing or partial requests.
  if (
    request.method !== 'GET' ||
    !SHELL_URLS.has(request.url) ||
    request.headers.has('authorization') ||
    request.headers.has('range')
  )
    return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      if (request.mode === 'navigate' && (request.url === ROOT.href || request.url === INDEX)) {
        // Online navigation should see a new deployment. Never replace the
        // public precached index with a runtime response.
        try {
          return await fetch(request);
        } catch {
          return (await cache.match(INDEX)) || Response.error();
        }
      }
      return (await cache.match(request.url)) || fetch(request);
    })(),
  );
});

import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { cp, copyFile, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// Only local build files and synthetic responses can be served here. The
// non-root scope mirrors a GitHub Pages project site, not an OAuth endpoint.
let server: Server;
let base: string;
let servedDir = resolve('dist');
const servedRequests: { path: string; credentialed: boolean }[] = [];
const scope = '/workbench/';
const types: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.webmanifest': 'application/manifest+json',
};

test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url!, 'http://127.0.0.1');
      const relative = url.pathname.slice(scope.length);
      if (!url.pathname.startsWith(scope)) {
        response.writeHead(404).end();
        return;
      }
      if (url.search || relative === 'api/private' || relative === 'callback') {
        response.writeHead(200, {
          'Content-Type': 'text/html',
          'Cache-Control': 'private, no-store',
        });
        response.end('synthetic private response');
        return;
      }
      const file = relative || 'index.html';
      if (
        !/^(?:index\.html|sw\.js|icon\.svg|oidc-field-cheat-sheet\.pdf|manifest\.webmanifest|assets\/[\w.-]+\.(?:js|css))$/.test(
          file,
        )
      ) {
        response.writeHead(404).end();
        return;
      }
      servedRequests.push({
        path: file,
        credentialed: Boolean(request.headers.cookie || request.headers.authorization),
      });
      const body = await readFile(resolve(servedDir, file));
      const extension = file.slice(file.lastIndexOf('.'));
      // Prevent the browser's normal HTTP cache masking a missing shell cache.
      response.writeHead(200, { 'Content-Type': types[extension], 'Cache-Control': 'no-cache' });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local fixture port');
  base = `http://127.0.0.1:${address.port}${scope}`;
});

test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'Service-worker offline controls are verified in Chromium.',
);

test.beforeEach(() => {
  servedDir = resolve('dist');
  servedRequests.length = 0;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function firstVisit(page: Page) {
  // Block the public analytics script: this is an entirely local offline test.
  await page.route('**/*', (route) =>
    route.request().url().startsWith(base) ? route.continue() : route.abort(),
  );
  await page.goto(base);
  await expect(
    page.getByRole('heading', { name: 'Understand OIDC before you wire it' }),
  ).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
          once: true,
        });
      });
    }
  });
}

async function cachedPaths(page: Page) {
  return page.evaluate(async () => {
    const urls = [];
    for (const name of await caches.keys()) {
      if (!name.startsWith('protocol-workbench-')) continue;
      const cache = await caches.open(name);
      urls.push(...(await cache.keys()).map((request) => new URL(request.url).pathname));
    }
    return urls.sort();
  });
}

test('first installed shell includes hashed scripts, styles and offline icon at a project scope', async ({
  page,
  context,
}) => {
  await firstVisit(page);
  const staticPaths = await cachedPaths(page);
  expect(staticPaths).toContain(`${scope}icon.svg`);
  expect(staticPaths).toContain(`${scope}oidc-field-cheat-sheet.pdf`);
  expect(
    staticPaths.some((path) => path.startsWith(`${scope}assets/`) && path.endsWith('.js')),
  ).toBe(true);
  expect(
    staticPaths.some((path) => path.startsWith(`${scope}assets/`) && path.endsWith('.css')),
  ).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Understand OIDC before you wire it' }),
  ).toBeVisible();
  expect(await page.evaluate(async () => (await fetch('./icon.svg')).ok)).toBe(true);
  const display = await page
    .locator('.product-header')
    .evaluate((header) => getComputedStyle(header).position);
  expect(display).toBe('sticky');
});

test('private synthetic responses, arbitrary navigations and query variants never enter the shell cache', async ({
  page,
  context,
}) => {
  await firstVisit(page);
  await page.evaluate(async () => {
    await fetch('./api/private', { headers: { Authorization: 'Synthetic fixture' } });
    await fetch('./icon.svg?fixture=private');
  });
  await page.goto(`${base}callback?fixture=private`);
  await expect(page.locator('body')).toHaveText('synthetic private response');
  expect(await cachedPaths(page)).not.toContain(`${scope}api/private`);
  expect(await cachedPaths(page)).not.toContain(`${scope}callback`);
  const cachedQueries = await page.evaluate(async () => {
    const urls = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      urls.push(...(await cache.keys()).map((request) => new URL(request.url).search));
    }
    return urls.filter(Boolean);
  });
  expect(cachedQueries).toEqual([]);
  await context.setOffline(true);
  await page.goto(base);
  await expect(
    page.getByRole('heading', { name: 'Understand OIDC before you wire it' }),
  ).toBeVisible();
  const apiAvailable = await page.evaluate(async () => {
    try {
      return (await fetch('./api/private', { headers: { Authorization: 'Synthetic fixture' } })).ok;
    } catch {
      return false;
    }
  });
  expect(apiAvailable).toBe(false);
});

test('a fresh build installs a new complete shell, removes the prior version and preserves unrelated caches', async ({
  page,
  context,
}) => {
  await firstVisit(page);
  const originalPaths = await cachedPaths(page);
  const oldScript = originalPaths.find(
    (path) => path.startsWith(`${scope}assets/`) && path.endsWith('.js'),
  )!;
  const oldFile = oldScript.slice(scope.length);
  const newFile = 'assets/index-next-build.js';
  const oldNames = await page.evaluate(() => caches.keys());
  expect(oldNames).toHaveLength(1);
  await page.evaluate(async () => {
    await caches.open('unrelated-fixture-cache');
    document.cookie = 'fixture_session=synthetic; path=/workbench/';
  });
  const temp = await mkdtemp(join(tmpdir(), 'workbench-build-swap-'));
  try {
    const nextDist = join(temp, 'dist');
    await cp(resolve('dist'), nextDist, { recursive: true });
    await rename(join(nextDist, oldFile), join(nextDist, newFile));
    const index = await readFile(join(nextDist, 'index.html'), 'utf8');
    await writeFile(join(nextDist, 'index.html'), index.replace(`./${oldFile}`, `./${newFile}`));
    // Vite copies the public service-worker template to dist before postbuild.
    await copyFile(resolve('public/sw.js'), join(nextDist, 'sw.js'));
    execFileSync(process.execPath, [resolve('scripts/postbuild.mjs')], { cwd: temp });
    servedDir = nextDist;
    servedRequests.length = 0;
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      const changed = new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
          once: true,
        });
      });
      await registration.update();
      await changed;
    });
    // Controller change may precede completion of asynchronous cache cleanup.
    await expect.poll(() => cachedPaths(page)).toContain(`${scope}${newFile}`);
    await expect.poll(() => cachedPaths(page)).not.toContain(oldScript);
    const names = await page.evaluate(() => caches.keys());
    expect(names).not.toContain(oldNames[0]);
    expect(names).toContain('unrelated-fixture-cache');
    const precacheRequests = servedRequests.filter(({ path }) => path !== 'sw.js');
    expect(precacheRequests.some(({ path }) => path === newFile)).toBe(true);
    expect(precacheRequests.every(({ credentialed }) => !credentialed)).toBe(true);
    await context.setOffline(true);
    await page.reload();
    await expect(
      page.getByRole('heading', { name: 'Understand OIDC before you wire it' }),
    ).toBeVisible();
  } finally {
    servedDir = resolve('dist');
    await rm(temp, { recursive: true, force: true });
  }
});

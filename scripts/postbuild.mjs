import { createHash } from 'node:crypto';
import { access, readFile, readdir, writeFile } from 'node:fs/promises';

const html = await readFile('dist/index.html', 'utf8');
if (!html.includes('./assets/') && !html.includes('assets/')) {
  throw new Error('Expected GitHub Pages-safe relative asset references.');
}

const localLinks = [...html.matchAll(/<link\b[^>]*\bhref="\.\/([^"?#]+)"/g)].map(
  (match) => match[1],
);
await Promise.all(localLinks.map((href) => access(`dist/${href}`)));

// Include production bundles and other static assets in the first shell install.
// Source maps and arbitrary public files are deliberately not included.
async function builtAssets(directory) {
  const files = [];
  for (const entry of await readdir(`dist/${directory}`, { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) files.push(...(await builtAssets(path)));
    else if (
      entry.isFile() &&
      /\.(?:m?js|css|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf)$/i.test(entry.name)
    ) {
      files.push(path);
    }
  }
  return files.sort();
}

const assets = await builtAssets('assets');
const worker = await readFile('dist/sw.js', 'utf8');
if (!worker.includes("'__BUILD_ID__'") || !worker.includes('/* BUILD_ASSETS */ []')) {
  throw new Error('Expected the service worker build placeholders.');
}
const hash = createHash('sha256').update(worker);
for (const file of [
  'index.html',
  'manifest.webmanifest',
  'icon.svg',
  'oidc-field-cheat-sheet.pdf',
  ...assets,
]) {
  hash
    .update(file)
    .update('\0')
    .update(await readFile(`dist/${file}`))
    .update('\0');
}
await writeFile(
  'dist/sw.js',
  worker
    .replace("'__BUILD_ID__'", JSON.stringify(hash.digest('hex').slice(0, 24)))
    .replace('/* BUILD_ASSETS */ []', JSON.stringify(assets.map((file) => `./${file}`))),
);

const notFound = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Return to Protocol Workbench</title>
  </head>
  <body>
    <p>Returning to Protocol Workbench…</p>
    <script>
      const parts = location.pathname.split('/').filter(Boolean);
      const base = location.hostname.endsWith('github.io') && parts.length ? '/' + parts[0] + '/' : '/';
      location.replace(base);
    </script>
    <noscript>This route does not exist. Open the site root to continue.</noscript>
  </body>
</html>
`;

await writeFile('dist/404.html', notFound);
await writeFile('dist/.nojekyll', '');

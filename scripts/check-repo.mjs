import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const errors = [];

function fail(msg) {
  errors.push(msg);
}

// 1. Collect JS files to syntax-check (root *.js and games/*.js)
const rootJsFiles = fs.readdirSync(root)
  .filter(f => f.endsWith('.js') && fs.statSync(path.join(root, f)).isFile())
  .sort();

const gamesDir = path.join(root, 'games');
const gameJsFiles = fs.existsSync(gamesDir)
  ? fs.readdirSync(gamesDir)
      .filter(f => f.endsWith('.js') && fs.statSync(path.join(gamesDir, f)).isFile())
      .map(f => path.join('games', f))
      .sort()
  : [];

for (const rel of [...rootJsFiles, ...gameJsFiles]) {
  try {
    execFileSync(process.execPath, ['--check', path.join(root, rel)], { stdio: 'pipe' });
  } catch (err) {
    fail(`Syntax error in ${rel}: ${(err.stderr || err.message || '').toString().trim()}`);
  }
}

// 2. Read APP_VERSION from nana-core.js and check version consistency
const corePath = path.join(root, 'nana-core.js');
const coreSrc = fs.readFileSync(corePath, 'utf8');
const appVerMatch = coreSrc.match(/export\s+const\s+APP_VERSION\s*=\s*["']([^"']+)["']/);
const appVersion = appVerMatch?.[1] || '';

if (!/^\d+\.\d+\.\d+$/.test(appVersion)) {
  fail(`Invalid or missing APP_VERSION in nana-core.js: "${appVersion}"`);
} else {
  const indexSrc = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const stylesSrc = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');

  // Check meta nanaphone-page-version
  const metaMatch = indexSrc.match(/<meta\s+name="nanaphone-page-version"\s+content="([^"]+)"/i);
  if (!metaMatch || metaMatch[1] !== appVersion) {
    fail(`index.html <meta name="nanaphone-page-version"> is "${metaMatch?.[1] ?? 'missing'}", expected "${appVersion}"`);
  }

  // Check window.__NANA_PAGE_VERSION
  const winVerMatch = indexSrc.match(/window\.__NANA_PAGE_VERSION\s*=\s*["']([^"']+)["']/);
  if (!winVerMatch || winVerMatch[1] !== appVersion) {
    fail(`index.html window.__NANA_PAGE_VERSION is "${winVerMatch?.[1] ?? 'missing'}", expected "${appVersion}"`);
  }

  // Check styles.css?v=X.Y.Z in index.html
  const stylesHrefRe = /href="styles\.css\?v=([^"]+)"/g;
  let stylesHrefFound = false;
  for (const m of indexSrc.matchAll(stylesHrefRe)) {
    stylesHrefFound = true;
    if (m[1] !== appVersion) {
      fail(`index.html styles.css?v=${m[1]}, expected "${appVersion}"`);
    }
  }
  if (!stylesHrefFound) fail('index.html is missing versioned styles.css?v=...');

  // Check every root .js <script> tag in index.html
  const scriptSrcRe = /<script\b[^>]*\bsrc="([^"?]+\.js)(?:\?v=([^"]+))?"/gi;
  for (const m of indexSrc.matchAll(scriptSrcRe)) {
    const src = m[1];
    const ver = m[2];
    // Skip external URLs or nested paths
    if (/^https?:\/\//i.test(src) || src.includes('/')) continue;
    if (rootJsFiles.includes(src)) {
      if (ver !== appVersion) {
        fail(`index.html <script src="${src}${ver ? `?v=${ver}` : ''}">, expected "?v=${appVersion}"`);
      }
    }
  }

  // Check --nana-styles-version in styles.css
  const cssVerMatch = stylesSrc.match(/--nana-styles-version:\s*["']([^"']+)["']/);
  if (!cssVerMatch || cssVerMatch[1] !== appVersion) {
    fail(`styles.css --nana-styles-version is "${cssVerMatch?.[1] ?? 'missing'}", expected "${appVersion}"`);
  }

  // Check every ./nana-*.js?v=X.Y.Z import in root .js files
  const importRe = /from\s+["'](\.\/nana-[^"'?]+\.js)(?:\?v=([^"']+))?["']/g;
  for (const rel of rootJsFiles) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const m of src.matchAll(importRe)) {
      const target = m[1];
      const ver = m[2];
      if (ver !== appVersion) {
        fail(`${rel} imports "${target}${ver ? `?v=${ver}` : ''}", expected "?v=${appVersion}"`);
      }
    }
  }
}

// 3. Validate manifest.webmanifest icons exist on disk
const manifestPath = path.join(root, 'manifest.webmanifest');
if (fs.existsSync(manifestPath)) {
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (Array.isArray(manifest.icons)) {
      for (const icon of manifest.icons) {
        const cleanSrc = String(icon?.src || '').split('?')[0];
        if (!cleanSrc || !fs.existsSync(path.join(root, cleanSrc))) {
          fail(`manifest.webmanifest icon missing on disk: "${icon?.src}"`);
        }
      }
    }
  } catch (err) {
    fail(`Invalid JSON in manifest.webmanifest: ${err.message}`);
  }
} else {
  fail('manifest.webmanifest not found');
}

if (errors.length > 0) {
  console.error(`REPO_CHECKS_FAILED (${errors.length} issue${errors.length === 1 ? '' : 's'}):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(`REPO_CHECKS_OK (v${appVersion})`);

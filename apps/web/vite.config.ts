import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

function readGit(cmd: string): string {
  try {
    return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf-8').trim();
  } catch {
    return '';
  }
}

function resolveSiteUrl(): string {
  const raw =
    process.env.VITE_SITE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : '') ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '') ||
    'https://wkwadrans.jakubpacocha.com';
  return raw.replace(/\/+$/, '');
}

function siteUrlHtmlPlugin(siteUrl: string): Plugin {
  return {
    name: 'inject-site-url',
    transformIndexHtml(html) {
      return html.replaceAll('%SITE_URL%', siteUrl);
    },
  };
}

function computeCityDataHashes(): Record<string, string> {
  const hashes: Record<string, string> = {};
  try {
    const dataRoot = new URL('./public/data/', import.meta.url);
    for (const entry of readdirSync(dataRoot).sort()) {
      const entryUrl = new URL(`${entry}/`, dataRoot);
      let isDir = false;
      try {
        isDir = statSync(entryUrl).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) continue;
      const files = readdirSync(entryUrl)
        .filter((f) => f.endsWith('.bin.gz') || f.endsWith('.bin') || f.endsWith('.json'))
        .sort();
      if (files.length === 0) continue;
      const hash = createHash('sha256');
      for (const file of files) {
        hash.update(file);
        hash.update(readFileSync(new URL(file, entryUrl)));
      }
      hashes[entry] = hash.digest('hex').slice(0, 8);
    }
  } catch {
    // Fallback to empty map
  }
  return hashes;
}

function getBuildDefines() {
  const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as {
    version?: string;
  };

  const envTag =
    process.env.VITE_RELEASE_TAG ||
    (process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : '') ||
    '';
  const gitTag =
    readGit('git describe --tags --exact-match --match "v[0-9]*" HEAD') ||
    readGit('git describe --tags --abbrev=0 --match "v[0-9]*"');
  const rawTag = envTag || gitTag;
  const fallbackVersion = pkg.version ?? '0.2.0';
  const normalizedVersion = (rawTag || fallbackVersion).replace(/^v/i, '');
  const releaseTag = rawTag ? (rawTag.startsWith('v') ? rawTag : `v${rawTag}`) : '';

  const envSha =
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    process.env.CF_PAGES_COMMIT_SHA ||
    process.env.COMMIT_REF ||
    '';
  const commitSha = readGit('git rev-parse HEAD') || envSha;
  const commitShort =
    readGit('git rev-parse --short HEAD') || (commitSha ? commitSha.slice(0, 7) : '');
  const commitDate = readGit('git log -1 --format=%cs');
  const buildDate = commitDate || new Date().toISOString().slice(0, 10);

  return {
    __APP_VERSION__: JSON.stringify(normalizedVersion),
    __APP_RELEASE_TAG__: JSON.stringify(releaseTag),
    __APP_COMMIT_SHA__: JSON.stringify(commitSha),
    __APP_COMMIT_SHORT__: JSON.stringify(commitShort),
    __APP_BUILD_DATE__: JSON.stringify(buildDate),
    __APP_REPO_URL__: JSON.stringify('https://github.com/JPacoch/wkwadrans'),
    __APP_DATA_HASHES__: JSON.stringify(computeCityDataHashes()),
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), siteUrlHtmlPlugin(resolveSiteUrl())],
  define: getBuildDefines(),
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
  },
});

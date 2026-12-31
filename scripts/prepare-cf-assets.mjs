#!/usr/bin/env node
/**
 * Builds the static assets directory `.cf-assets/` for Cloudflare Workers Assets deployment:
 *  - Copies `public/**` -> `.cf-assets/**`
 *  - Copies strictly allowlisted `src/domain/*.js` -> `.cf-assets/src/domain/*.js`
 *  - Copies strictly allowlisted `src/data/*.js` -> `.cf-assets/src/data/*.js`
 *  - Never includes `src/server/*`, `src/worker/*`, `data/*`, or dotfiles.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT_DIR, '.cf-assets');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const SRC_DIR = path.join(ROOT_DIR, 'src');

const EXCLUDED_PUBLIC_PATHS = new Set(['prototypes.html', 'js/prototypesStudio.js']);

function copyDirClean(src, dest, relPrefix = '') {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (EXCLUDED_PUBLIC_PATHS.has(relPath)) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirClean(srcPath, destPath, relPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function copyAllowlistedJs(subDir) {
  const srcSub = path.join(SRC_DIR, subDir);
  const destSub = path.join(OUT_DIR, 'src', subDir);
  fs.mkdirSync(destSub, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(srcSub, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!/^[A-Za-z0-9_-]+\.js$/.test(entry.name)) continue;
    fs.copyFileSync(path.join(srcSub, entry.name), path.join(destSub, entry.name));
    count += 1;
  }
  return count;
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
copyDirClean(PUBLIC_DIR, OUT_DIR);
const domainCount = copyAllowlistedJs('domain');
const dataCount = copyAllowlistedJs('data');

let totalFiles = 0;
let totalBytes = 0;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile()) {
      totalFiles += 1;
      totalBytes += fs.statSync(full).size;
    }
  }
}
walk(OUT_DIR);

console.log(
  `Prepared .cf-assets: ${totalFiles} files (${(totalBytes / 1024).toFixed(1)} KB), including ${domainCount} domain + ${dataCount} data modules.`
);

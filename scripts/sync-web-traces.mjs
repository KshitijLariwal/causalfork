#!/usr/bin/env node
/**
 * Copies compact trace shards (excluding the 3.1 MB whowhen-full.json)
 * into apps/web/public/traces/ so initial load stays fast (< 1s).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(REPO_ROOT, 'data/traces');
const DEST_DIR = path.join(REPO_ROOT, 'apps/web/public/traces');
const SHARDS = ['catalog.json', 'whowhen-featured.json', 'trail-curated.json'];

fs.mkdirSync(DEST_DIR, { recursive: true });

let totalBytes = 0;
for (const file of SHARDS) {
  const src = path.join(SRC_DIR, file);
  const dest = path.join(DEST_DIR, file);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing trace shard: ${src}`);
  }
  fs.copyFileSync(src, dest);
  const size = fs.statSync(dest).size;
  totalBytes += size;
  console.log(`Synced ${file} (${Math.round(size / 1024)} KB)`);
}

console.log(`Synced ${SHARDS.length} shards into apps/web/public/traces/ (${(totalBytes / 1024).toFixed(1)} KB total)`);

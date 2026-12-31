import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..');

/**
 * Resolves and starts an ephemeral Vite SSR module loader using the Vite
 * binary already shipped via devDependency `vitest` — zero extra npm packages.
 */
export async function createWorkspaceLoader() {
  const req = createRequire(import.meta.url);
  const vitestEntry = req.resolve('vitest');
  const viteEntry = req.resolve('vite', { paths: [vitestEntry] });
  const { createServer } = await import(viteEntry);

  const server = await createServer({
    root: REPO_ROOT,
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
    logLevel: 'error',
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: {
      alias: {
        '@causalfork/causal-core': path.join(REPO_ROOT, 'packages/causal-core/src/index.ts'),
        '@causalfork/cedar-ir': path.join(REPO_ROOT, 'packages/cedar-ir/src/index.ts'),
        '@causalfork/sandbox': path.join(REPO_ROOT, 'packages/sandbox/src/index.ts'),
        '@causalfork/browser-ml': path.join(REPO_ROOT, 'packages/browser-ml/src/index.ts'),
      },
    },
  });

  return {
    async load(relPath) {
      const normalized = relPath.startsWith('/') ? relPath : `/${relPath}`;
      return server.ssrLoadModule(normalized);
    },
    async close() {
      await server.close();
    },
  };
}

export function getGitCommitSha() {
  try {
    return execSync('git rev-parse HEAD', { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

export function ensureResultsDir() {
  const dir = path.join(REPO_ROOT, 'evals/results');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function loadDevVars(rootDir = REPO_ROOT) {
  const vars = {};
  const filePath = path.join(rootDir, '.dev.vars');
  if (!fs.existsSync(filePath)) return vars;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    vars[k] = v;
  }
  return vars;
}

export function sanitizeText(raw) {
  return String(raw ?? '')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]')
    .replace(/sk-or-v1-[0-9a-fA-F]{16,}/g, '[REDACTED]')
    .replace(/gsk_[0-9A-Za-z]{16,}/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 240);
}

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(__dirname, 'migrations');
const d1Migrations = await readD1Migrations(migrationsDir);

export default defineConfig({
  resolve: {
    alias: {
      '@causalfork/browser-ml': path.resolve(__dirname, 'packages/browser-ml/src/index.ts'),
      '@causalfork/causal-core': path.resolve(__dirname, 'packages/causal-core/src/index.ts'),
      '@causalfork/cedar-ir/wasm': path.resolve(__dirname, 'packages/cedar-ir/src/wasm.ts'),
      '@causalfork/cedar-ir': path.resolve(__dirname, 'packages/cedar-ir/src/index.ts'),
      '@causalfork/sandbox': path.resolve(__dirname, 'packages/sandbox/src/index.ts'),
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['tests/unit/**/*.test.ts'],
        },
      },
      {
        extends: true,
        plugins: [
          cloudflareTest({
            remoteBindings: false,
            wrangler: {
              configPath: path.resolve(__dirname, 'wrangler.jsonc'),
            },
            miniflare: {
              compatibilityDate: '2026-08-22',
              bindings: {
                WEBHOOK_HMAC_SECRET: 'test-local-hmac-secret-do-not-use-in-prod',
                TEST_MIGRATIONS: d1Migrations,
              },
            },
          }),
        ],
        test: {
          name: 'worker',
          include: ['tests/worker/**/*.test.ts'],
        },
      },
    ],
  },
});

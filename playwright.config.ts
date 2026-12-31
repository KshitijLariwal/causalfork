import { defineConfig } from '@playwright/test';

const isDurable = process.env.DURABLE_E2E === '1';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  timeout: 60_000,
  reporter: [['list']],
  use: {
    baseURL: isDurable ? 'http://127.0.0.1:8787' : 'http://127.0.0.1:4173',
    headless: true,
    trace: 'off',
    launchOptions: isDurable
      ? {
          args: [
            '--enable-unsafe-webgpu',
            '--use-vulkan=swiftshader',
            '--enable-unsafe-swiftshader',
            '--ignore-gpu-blocklist',
          ],
        }
      : {},
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
  webServer: isDurable
    ? {
        command: 'npx wrangler dev --port 8787 --ip 127.0.0.1 --local',
        url: 'http://127.0.0.1:8787/api/health',
        reuseExistingServer: false,
        timeout: 60_000,
      }
    : {
        command: 'pnpm --filter @causalfork/web preview --port 4173 --strictPort',
        url: 'http://127.0.0.1:4173',
        reuseExistingServer: false,
        timeout: 30_000,
      },
});

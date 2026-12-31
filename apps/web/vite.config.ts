import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@causalfork/causal-core': path.resolve(repoRoot, 'packages/causal-core/src/index.ts'),
      '@causalfork/cedar-ir': path.resolve(repoRoot, 'packages/cedar-ir/src/index.ts'),
    },
  },
  optimizeDeps: {
    exclude: ['@cedar-policy/cedar-wasm'],
  },
  server: {
    port: 5173,
    fs: {
      allow: [repoRoot],
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
});

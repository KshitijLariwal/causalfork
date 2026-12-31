import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

/**
 * Returns HTTP 200 { ok: false, mode: "static_preview" } for /api/health during
 * `vite preview` so static preview never triggers a 404 console.error.
 */
function staticPreviewHealthPlugin(): Plugin {
  return {
    name: 'causalfork-static-preview-health',
    configurePreviewServer(server) {
      server.middlewares.use('/api/health', (_req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ ok: false, mode: 'static_preview' }));
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), staticPreviewHealthPlugin()],
  resolve: {
    alias: {
      '@causalfork/browser-ml': path.resolve(repoRoot, 'packages/browser-ml/src/index.ts'),
      '@causalfork/causal-core': path.resolve(repoRoot, 'packages/causal-core/src/index.ts'),
      '@causalfork/cedar-ir': path.resolve(repoRoot, 'packages/cedar-ir/src/index.ts'),
      '@causalfork/sandbox': path.resolve(repoRoot, 'packages/sandbox/src/index.ts'),
    },
  },
  optimizeDeps: {
    exclude: ['@cedar-policy/cedar-wasm', '@huggingface/transformers', 'quickjs-emscripten'],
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

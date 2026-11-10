import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  root: 'src/web',
  publicDir: '../../samples',
  plugins: [react(), tailwindcss()],
  build: { outDir: '../../dist', emptyOutDir: true, target: 'es2022' },
  server: { port: 3083, strictPort: true },
  optimizeDeps: { exclude: ['@duckdb/duckdb-wasm'] },
  test: { root: '.', include: ['tests/**/*.test.ts'], testTimeout: 30000 },
} as never);

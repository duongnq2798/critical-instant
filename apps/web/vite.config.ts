import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// VITE_STATIC=1 builds the in-browser version (GitHub Pages): relative base, the engine in a worker,
// and the bundled traces from static-data/ (written by scripts/static-data.ts).
const STATIC = process.env.VITE_STATIC === '1';

export default defineConfig({
  plugins: [react()],
  base: STATIC ? './' : '/',
  publicDir: STATIC ? 'static-data' : 'public',
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:8787' } },
  build: { target: 'es2022', sourcemap: false, outDir: STATIC ? 'dist-static' : 'dist' },
  worker: { format: 'es' },
});

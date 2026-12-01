import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { WEB_SECURITY_HEADERS } from './security-headers.ts';

const API = process.env.AXION_API || 'http://127.0.0.1:5191';
// When the API drops a streamed response (restart), end the browser's side too, so EventSource reconnects at once
// instead of holding a silent, dead stream (http-proxy keeps it open otherwise).
type Proxy = { on: (ev: 'proxyRes', f: (up: NodeJS.ReadableStream & { on: (e: string, f: () => void) => void }, req: unknown, res: { destroy: () => void; writableEnded: boolean }) => void) => void };
const apiProxy = { target: API, changeOrigin: false, configure: (proxy: Proxy) => { proxy.on('proxyRes', (up, _req, res) => { up.on('aborted', () => res.destroy()); up.on('close', () => { if (!res.writableEnded) res.destroy(); }); }); } };

export default defineConfig({
  // fast deploy (2026-11-30): the Guard's checks run browser scripts in parallel lanes, each with its own vite dev server;
  // lane i > 0 gets its own dep-optimizer cache (AXION_VITE_CACHE_DIR, set only by evolve/slot/run-checks.sh), so two servers
  // never rewrite one cache. Unset everywhere else: vite's default node_modules/.vite
  ...(process.env.AXION_VITE_CACHE_DIR ? { cacheDir: process.env.AXION_VITE_CACHE_DIR } : {}),
  plugins: [react()],
  resolve: { alias: { '@contracts': fileURLToPath(new URL('../shared/contracts/src/index.ts', import.meta.url)), '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // H19: shared/contracts lies outside the root, so chokidar watches its files one by one by inode. An atomic rename (git merge, editor save) swaps the
  // inode and every second change goes unseen. Polling (300 ms) is rename-proof. Check with scripts/shared-watch-check.sh.
  // /api goes to the AXION server (127.0.0.1:5191; AXION_API=http://127.0.0.1:5192 for the e2e server).
  server: { host: '127.0.0.1', port: 5190, strictPort: false, watch: { usePolling: true, interval: 300 }, proxy: { '/api': apiProxy }, fs: { allow: ['.', '../shared'], deny: ['.env', '.env.*', '*.dump', '**/backups/**', '**/server/**'] } },
  preview: { host: '127.0.0.1', port: 4190, proxy: { '/api': apiProxy }, headers: WEB_SECURITY_HEADERS }, // cycle 14: strict CSP on the built app
  build: { chunkSizeWarningLimit: 400 },
});

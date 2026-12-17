import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

declare const process: { env: Record<string, string | undefined> };

// Pure browser-first build: no proxy, no server-side code, no env secrets baked in.
// Only variables prefixed with VITE_PUBLIC_ are exposed to client code (see docs/SECURITY.md).
export default defineConfig({
  base: process.env.GITHUB_ACTIONS ? '/web-tool-video-AI/' : '/',
  plugins: [react()],
  envPrefix: 'VITE_PUBLIC_',
  server: {
    port: 5173,
    strictPort: false,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 1600,
  },
});

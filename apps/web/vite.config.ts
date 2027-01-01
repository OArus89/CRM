import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { thirdPartyNotices } from './third-party-notices.ts';

// `pnpm dev` runs this dev server next to the API server and sends /api to it, using the
// same MOTOSERVICE_* settings as the server.
const listen = process.env.MOTOSERVICE_LISTEN || undefined;
const apiHost = listen === undefined ? 'localhost' : listen.includes(':') ? `[${listen}]` : listen;
const apiPort = process.env.MOTOSERVICE_HTTPS_PORT || '8443';

export default defineConfig({
  // thirdPartyNotices checks what the others wrote, so it comes last.
  plugins: [react(), tailwindcss(), thirdPartyNotices()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: `https://${apiHost}:${apiPort}`,
        // Development only. The server creates its development CA on first start, after this
        // config is loaded, so the proxy can't pin it. Production has no proxy.
        secure: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});

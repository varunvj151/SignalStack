import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Prevents accidentally shipping a Cloudflare Pages production bundle pointed at localhost.
 */
function guardCloudflarePagesProductionEnv() {
  return {
    name: 'guard-cf-pages-prod-env',
    configResolved(config) {
      if (config.command !== 'build' || process.env.CF_PAGES !== '1') {
        return;
      }

      const apiBase = (process.env.VITE_API_BASE_URL || '').trim();
      const socketUrl = (process.env.VITE_SOCKET_URL || '').trim();

      if (!apiBase) {
        throw new Error(
          'Cloudflare Pages build requires VITE_API_BASE_URL to be configured.'
        );
      }
      if (/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(apiBase)) {
        throw new Error(
          'Cloudflare Pages production build must not use a localhost VITE_API_BASE_URL.'
        );
      }
      if (socketUrl && /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(socketUrl)) {
        throw new Error(
          'Cloudflare Pages production build must not use a localhost VITE_SOCKET_URL.'
        );
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), guardCloudflarePagesProductionEnv()],
  server: {
    port: 5173,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/test/setup.js',
  },
});
